import Hls from 'hls.js';
import { HlsScan } from '../lib/hls-scan';
import { scanTrack, scanSettings } from '../lib/hls-keyframes';
import { createSignal, onCleanup, onMount, Show } from 'solid-js';
import { storage } from 'wxt/utils/storage';
import { fetchFiles, fetchSubtitle, fetchVideo } from '../lib/api';
import {
  findSubtitle,
  legacyPlayback,
  loadPlaylist,
  parseSRT,
  usesStereo,
  type PlaylistItem,
  type SubtitleEntry,
  type VideoInfo,
} from '../lib/playback';
import type { mountScene } from '../lib/scene';

const autoNextSetting = storage.defineItem('local:vr_auto_next', {
  fallback: false,
});
let playlistCache: { cid: string; items: PlaylistItem[] } | undefined;

export default function VideoPlayer(props: {
  pickcode: string;
  name: string;
  cid: string;
  onClose: () => void;
  onOfficial: (pickcode: string) => void;
}) {
  const lifetime = new AbortController();
  const [autoNext, setAutoNext] = createSignal(false);
  const [mode, setMode] = createSignal<'sbs' | '2d'>('sbs');
  const [loading, setLoading] = createSignal(true);
  const [message, setMessage] = createSignal('');
  const [problem, setProblem] = createSignal('');
  const [caption, setCaption] = createSignal('');
  const [progress, setProgress] = createSignal(0);
  let dialog!: HTMLDialogElement;
  let canvas!: HTMLCanvasElement;
  let video!: HTMLVideoElement;
  let renderer: ReturnType<typeof mountScene> | undefined;
  let hls: Hls | undefined;
  let playlist: PlaylistItem[] = [];
  let index = 0;
  let chosen: PlaylistItem = {
    pickcode: props.pickcode,
    name: props.name,
    cid: props.cid,
  };
  let runningCode = '';
  let requestNumber = 0;
  let captions: SubtitleEntry[] = [];
  let subtitleRequest: AbortController | undefined;
  let playingSource = false;
  let refreshing: number | undefined;
  let recovered = false;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  let seekTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingSeek: number | null = null;

  const [debug, setDebug] = createSignal(false);
  const [stats, setStats] = createSignal('');
  let scanner: HlsScan | undefined;
  const offsets = new Map<number, number>();
  let phase: 'Playback' | 'Scan' | 'Returning' = 'Playback',
    enabled = true,
    direction = 0;
  let shouldPlay = false,
    drawn: number | undefined,
    grid: number | undefined,
    target = 0,
    release = 0,
    resume = 0,
    epoch = 0;
  function updateStats() {
    if (!debug()) return;
    const a = scanner?.stats;
    setStats(
      [
        phase +
          ' · ' +
          (enabled &&
          seekTimer === undefined &&
          hls &&
          typeof VideoDecoder !== 'undefined' &&
          scanTrack(hls)
            ? 'HLS Scan'
            : '原生 Seek') +
          ' · S 切换 / D 隐藏',
        '关键帧 ' +
          (drawn?.toFixed(4) ?? '—') +
          ' s · 目标 ' +
          target.toFixed(4) +
          ' s · 播放 ' +
          video.currentTime.toFixed(4) +
          ' s',
        '画面 ' +
          (a?.drawn ?? 0) +
          ' FPS · 供帧 ' +
          (a?.fps ?? 0) +
          ' FPS · 场景 ' +
          (renderer?.fps() || 0).toFixed(0) +
          ' FPS',
        '在途 ' +
          (a?.active ?? 0) +
          ' / 3 · 收尾 ' +
          (a?.draining ?? 0) +
          ' · 就绪 ' +
          (a?.buffered ?? 0) +
          ' / 8 · ' +
          (a?.mbps ?? 0).toFixed(2) +
          ' Mbps',
        '缓存 ' +
          ((a?.hitRate ?? 0) * 100).toFixed(0) +
          '% · 失败 ' +
          (a?.failures ?? 0) +
          ' · 恢复 ' +
          resume.toFixed(1) +
          ' ms',
      ].join('\n'),
    );
  }
  function resetScan() {
    epoch++;
    direction = 0;
    phase = 'Playback';
    drawn = grid = undefined;
    target = resume = 0;
    offsets.clear();
    scanner?.dispose();
    scanner = undefined;
    renderer?.clearPreview();
    clearTimeout(seekTimer);
    seekTimer = undefined;
    pendingSeek = null;
  }
  function handoff() {
    if (
      phase !== 'Returning' ||
      video.seeking ||
      video.error ||
      video.readyState < 2 ||
      !renderer?.showVideo()
    )
      return;
    const id = epoch;
    phase = 'Playback';
    if (shouldPlay) play();
    renderer.afterDraw(() => {
      if (id === epoch) {
        resume = performance.now() - release;
        updateStats();
      }
    });
    updateCaption();
  }
  function finishScan() {
    if (phase !== 'Scan') return;
    scanner?.cancel();
    phase = 'Returning';
    epoch++;
    release = performance.now();
    target = drawn ?? target;
    setProgress((100 * target) / video.duration);
    video.currentTime = target;
    updateStats();
  }
  function startSeek(sign: number) {
    if (direction === sign || !Number.isFinite(video.duration) || video.error)
      return;
    direction = sign;
    if (seekTimer !== undefined) {
      clearTimeout(seekTimer);
      seekTimer = undefined;
      nativeSeek(sign);
      return;
    }
    const track =
      enabled && hls && typeof VideoDecoder !== 'undefined'
        ? scanTrack(hls)
        : undefined;
    const offset = track && offsets.get(track.startCC);
    if (!track || offset === undefined || !renderer) {
      finishScan();
      nativeSeek(sign);
      return;
    }
    if (
      scanner &&
      (scanner.fragments !== track.fragments || scanner.offset !== offset)
    ) {
      scanner.dispose();
      scanner = undefined;
    }
    // Reuse the Lab grid for immediate retracing. Snapping playback to a
    // fragment PTS must not shift subsequent LRU lookups.
    const retrace =
      scanner &&
      grid !== undefined &&
      drawn !== undefined &&
      (phase === 'Returning' || Math.abs(video.currentTime - drawn) < 1);
    scanner ??= new HlsScan(track.fragments, offset, renderer);
    const anchor =
      phase === 'Scan' || retrace
        ? (grid ?? target)
        : phase === 'Returning'
          ? target
          : video.currentTime;
    if (phase === 'Playback') {
      shouldPlay = !video.paused;
      video.pause();
    }
    if (phase !== 'Scan') {
      drawn = grid = undefined;
      resume = 0;
    }
    pendingSeek = null;
    phase = 'Scan';
    epoch++;
    target = Math.max(
      0,
      Math.min(video.duration - 0.05, anchor + sign * scanSettings.step),
    );
    setCaption('');
    scanner.start(
      anchor,
      sign,
      video.duration,
      drawn,
      (time, point) => {
        drawn = time;
        grid = point;
        target = time;
        setProgress((100 * time) / video.duration);
      },
      () => {
        toast('连续关键帧失败，本次使用原生 Seek，松键后可重试');
        finishScan();
        // Do not depend on a successful handoff to start handling held keys.
        if (direction) nativeSeek(direction);
      },
    );
    updateStats();
  }
  function toast(text: string) {
    clearTimeout(toastTimer);
    setMessage(text);
    toastTimer = setTimeout(() => setMessage(''), 2000);
  }

  function showMode(sbs: boolean) {
    setMode(sbs ? 'sbs' : '2d');
    renderer?.mode(sbs);
    toast(sbs ? '🥽 SBS 180°' : '📺 2D 平面');
  }

  function play() {
    const selection = requestNumber;
    const isCurrent = () =>
      !lifetime.signal.aborted && selection === requestNumber;
    void video
      .play()
      .catch((error: DOMException) => {
        if (!isCurrent() || error.name === 'AbortError') return;
        if (error.name !== 'NotAllowedError' || video.muted) throw error;
        video.muted = true;
        return video.play();
      })
      .catch(() => {
        if (isCurrent()) toast('按空格开始播放');
      });
  }

  function applySource(url: string, resume = 0, keepPaused = false) {
    resetScan();
    playingSource = false;
    hls?.destroy();
    hls = undefined;
    video.pause();
    video.removeAttribute('src');
    video.load();
    pendingSeek = null;
    stopSeek();
    playingSource = true;
    if (resume > 0) {
      const selection = requestNumber;
      video.addEventListener(
        'loadedmetadata',
        () => {
          if (selection === requestNumber && resume < video.duration) {
            video.currentTime = resume;
          }
        },
        { once: true, signal: lifetime.signal },
      );
    }
    // Direct media files use Chromium's own decoder. The legacy 115 stream is HLS.
    const direct = /\.(mp4|webm|m4v)$/i.test(new URL(url).pathname);
    if (!direct && Hls.isSupported()) {
      const player = new Hls({ ...legacyPlayback.hls });
      hls = player;
      player.on(Hls.Events.INIT_PTS_FOUND, (_, data) => {
        if (hls === player && data.id === 'main' && data.timescale)
          offsets.set(data.frag.cc, data.initPTS / data.timescale);
      });
      player.on(Hls.Events.MANIFEST_PARSED, () => {
        if (hls === player && !keepPaused) play();
      });
      player.on(Hls.Events.ERROR, (_, detail) => {
        if (!detail.fatal || hls !== player) return;
        if (import.meta.env.DEV)
          console.debug('[Cloud115] HLS', detail.type, detail.details);
        void recover();
      });
      player.loadSource(url);
      player.attachMedia(video);
    } else {
      video.src = url;
      play();
    }
  }

  async function recover() {
    const current = requestNumber;
    if (!playingSource || refreshing === current || lifetime.signal.aborted)
      return;
    if (recovered) {
      hls?.stopLoad();
      setProblem('播放出错');
      return;
    }
    recovered = true;
    refreshing = current;
    const code = runningCode;
    const keepPaused = phase !== 'Playback' && !shouldPlay;
    const position =
      phase === 'Playback' ? video.currentTime : (drawn ?? target);
    try {
      const fresh = await fetchVideo(code);
      if (lifetime.signal.aborted || current !== requestNumber) return;
      if (!fresh.video_url) throw new Error('播放出错');
      applySource(fresh.video_url, position, keepPaused);
    } catch {
      if (!lifetime.signal.aborted && current === requestNumber)
        setProblem('播放出错');
    } finally {
      if (refreshing === current) refreshing = undefined;
    }
  }

  function updateCaption() {
    const time = video.currentTime;
    setCaption(
      captions.find((entry) => time >= entry.start && time <= entry.end)
        ?.text ?? '',
    );
  }

  async function loadSubtitles(info: VideoInfo, item: PlaylistItem) {
    const previous = subtitleRequest;
    previous?.abort();
    const request = new AbortController();
    subtitleRequest = request;
    captions = [];
    setCaption('');
    try {
      const code = await findSubtitle(
        info.file_name,
        item.cid,
        info.parent_id,
        fetchFiles,
        request.signal,
      );
      if (!code || request.signal.aborted) return;
      const text = await fetchSubtitle(code);
      if (!request.signal.aborted && text) {
        captions = parseSRT(text);
        updateCaption();
      }
    } catch {
      /* Missing subtitles never interrupt video. */
    }
  }

  async function select(item: PlaylistItem, initialInfo?: VideoInfo) {
    resetScan();
    chosen = item;
    const current = ++requestNumber;
    setProblem('');
    setLoading(true);
    try {
      const info = initialInfo ?? (await fetchVideo(item.pickcode));
      if (lifetime.signal.aborted || current !== requestNumber) return;
      if (!info.video_url) throw new Error('视频正在转码中');
      recovered = false;
      runningCode = item.pickcode;
      applySource(info.video_url);
      void loadSubtitles(info, item);
      if (playlist.length > 1)
        toast(
          `📁 播放列表: ${index + 1}/${playlist.length} ${autoNext() ? '🔁连播ON' : ''}`,
        );
    } catch (error) {
      if (!lifetime.signal.aborted && current === requestNumber) {
        setProblem(error instanceof Error ? error.message : '切换失败');
      }
    } finally {
      if (!lifetime.signal.aborted && current === requestNumber)
        setLoading(false);
    }
  }

  function navigate(next: number) {
    const item = playlist[next];
    if (!item) return;
    index = next;
    void select(item);
  }

  function removeCurrent() {
    if (playlist.length <= 1) {
      props.onClose();
      return;
    }
    playlist.splice(index, 1);
    playlistCache = { cid: props.cid, items: playlist };
    navigate(Math.min(index, playlist.length - 1));
  }

  function doSeek(time: number) {
    if (video.seeking) pendingSeek = time;
    else video.currentTime = time;
    video.muted = false;
  }

  function nativeSeek(direction: number) {
    if (seekTimer !== undefined) return;
    function tick() {
      if (!Number.isFinite(video.duration)) {
        stopSeek();
        return;
      }
      doSeek(
        Math.max(
          0,
          Math.min(
            video.duration,
            video.currentTime + direction * legacyPlayback.seekSeconds,
          ),
        ),
      );
      seekTimer = setTimeout(tick, legacyPlayback.seekRepeatMs);
    }
    tick();
  }

  function stopSeek() {
    direction = 0;
    finishScan();
    clearTimeout(seekTimer);
    seekTimer = undefined;
  }

  function onKey(event: KeyboardEvent) {
    const key = event.key;
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing)
      return;
    const target = event.target as Element | null;
    if (target?.closest?.('input,textarea,select,[contenteditable]')) return;
    if (key === 'Escape' || key.toLowerCase() === 'q') {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
      return;
    }
    if (
      !video.duration ||
      (target?.closest?.('button') && (key === 'Enter' || key === ' '))
    )
      return;
    if (key.toLowerCase() === 'd' && !event.repeat) {
      setDebug(!debug());
      updateStats();
    } else if (
      key.toLowerCase() === 's' &&
      !event.repeat &&
      !direction &&
      phase === 'Playback'
    ) {
      enabled = !enabled;
      scanner?.dispose();
      scanner = undefined;
      toast(enabled ? '独立关键帧 Scan' : '原生 Seek');
      updateStats();
    } else if (key === 'a' && !event.repeat) {
      const next = !autoNext();
      setAutoNext(next);
      void autoNextSetting.setValue(next).catch(() => {});
      toast(next ? '🔁 自动连播: ON' : '🔁 自动连播: OFF');
    } else if (key === 'ArrowUp') navigate(index - 1);
    else if (key === 'ArrowDown') navigate(index + 1);
    else if ((key === 'Delete' || key === 'Enter') && !event.repeat)
      removeCurrent();
    else if ((key === ' ' || key === 'Spacebar') && !event.repeat) {
      video.muted = false;
      if (phase !== 'Playback') shouldPlay = !shouldPlay;
      else if (video.paused) play();
      else video.pause();
    } else if (key.toLowerCase() === 'm' && !event.repeat)
      video.muted = !video.muted;
    else if (key.toLowerCase() === 'f' && !event.repeat) {
      if (document.fullscreenElement)
        void document.exitFullscreen().catch(() => {});
      else void dialog.requestFullscreen().catch(() => {});
    } else if (key.toLowerCase() === 'v' && !event.repeat)
      showMode(mode() !== 'sbs');
    else if (key === 'ArrowLeft') startSeek(-1);
    else if (key === 'ArrowRight') startSeek(1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  onMount(() => {
    dialog.showModal();
    const refresh = window.setInterval(updateStats, 250);
    lifetime.signal.addEventListener(
      'abort',
      () => window.clearInterval(refresh),
      { once: true },
    );
    for (const name of ['canplay', 'loadeddata'])
      video.addEventListener(name, handoff, { signal: lifetime.signal });
    canvas.focus();
    window.addEventListener(
      'resize',
      () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => renderer?.resize(), 100);
      },
      { signal: lifetime.signal },
    );
    window.addEventListener('blur', stopSeek, { signal: lifetime.signal });

    const first = chosen;
    void Promise.all([
      fetchVideo(first.pickcode),
      import('../lib/scene'),
      autoNextSetting.getValue().catch(() => false),
    ])
      .then(async ([info, scene, next]) => {
        if (lifetime.signal.aborted) return;
        renderer = scene.mountScene(canvas, video, lifetime.signal);
        setAutoNext(next);
        const saved =
          playlistCache?.cid === first.cid ? playlistCache.items : undefined;
        const entries =
          saved ?? (await loadPlaylist(first.cid, fetchFiles, lifetime.signal));
        if (lifetime.signal.aborted) return;
        playlist = entries;
        const match = playlist.findIndex(
          (item) => item.pickcode === first.pickcode,
        );
        if (match < 0) {
          playlist = [first, ...playlist].sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { numeric: true }),
          );
          index = playlist.indexOf(first);
        } else index = match;
        playlistCache = { cid: first.cid, items: playlist };
        await select(first, info);
      })
      .catch((error) => {
        if (lifetime.signal.aborted) return;
        setProblem(
          error instanceof Error
            ? '初始化失败: ' + error.message
            : '播放器初始化失败',
        );
        setLoading(false);
      });
  });

  onCleanup(() => {
    resetScan();
    lifetime.abort();
    subtitleRequest?.abort();
    clearTimeout(toastTimer);
    clearTimeout(resizeTimer);
    stopSeek();
    hls?.destroy();
    renderer?.dispose();
    video.pause();
    video.removeAttribute('src');
    video.load();
    const shadow = dialog.getRootNode() as ShadowRoot;
    if (shadow.fullscreenElement === dialog)
      void document.exitFullscreen().catch(() => {});
    if (dialog.open) dialog.close();
  });

  return (
    <dialog
      ref={(el) => {
        dialog = el;
      }}
      class="legacy-player"
      aria-label="Explorer 播放器"
      on:keydown={onKey}
      on:keyup={(event) => {
        if (event.key === (direction < 0 ? 'ArrowLeft' : 'ArrowRight'))
          stopSeek();
      }}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
    >
      <video
        ref={(el) => {
          video = el;
        }}
        playsinline
        loop={false}
        data-explorer-media
        onLoadedMetadata={() =>
          showMode(usesStereo(video.videoWidth, video.videoHeight))
        }
        onSeeked={() => {
          if (phase === 'Scan') return;
          handoff();
          if (pendingSeek === null) return;
          const time = pendingSeek;
          pendingSeek = null;
          video.currentTime = time;
        }}
        on:ended={() => {
          if (autoNext()) navigate(index + 1);
        }}
        onError={() => {
          if (playingSource && !hls) void recover();
        }}
        onTimeUpdate={() => {
          if (phase !== 'Playback') return;
          updateCaption();
          setProgress(
            video.duration ? (video.currentTime / video.duration) * 100 : 0,
          );
        }}
      />
      <canvas
        ref={(el) => {
          canvas = el;
        }}
        tabIndex={0}
        aria-label="Explorer 视频画面"
        data-mode={mode()}
      />
      <button
        type="button"
        class="legacy-player-close explorer-action"
        onClick={props.onClose}
        aria-label="关闭播放器"
      >
        ✕
      </button>
      <Show when={debug()}>
        <pre class="legacy-player-stats">{stats()}</pre>
      </Show>
      <Show when={message()}>
        <div role="status" class="legacy-player-toast">
          {message()}
        </div>
      </Show>
      <Show when={caption()}>
        <div class="legacy-player-caption">{caption()}</div>
      </Show>
      <div class="legacy-player-progress" aria-hidden="true">
        <div style={{ width: progress() + '%' }} />
      </div>
      <Show when={loading() || problem()}>
        <div class="legacy-player-feedback">
          <Show when={problem()} fallback={<p role="status">正在加载视频…</p>}>
            <p role="alert">{problem()}</p>
            <button
              type="button"
              class="explorer-action"
              onClick={() => props.onOfficial(chosen.pickcode)}
            >
              用 115 官方播放器打开
            </button>
          </Show>
        </div>
      </Show>
    </dialog>
  );
}
