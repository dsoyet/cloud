import { localSubtitles } from '../lib/local-subtitles';
import { createSignal, onCleanup, onMount, Show } from 'solid-js';
import { mountScene } from '../lib/scene';
import { usesStereo, type SubtitleEntry } from '../lib/playback';
import { ScanEngine } from '../lib/local-scan';

const clock = (s: number) =>
  new Date(Math.max(0, s || 0) * 1000).toISOString().slice(11, 19);
const ms = (n: number) => n.toFixed(1);
export default function LocalPlayer(props: {
  file: File;
  subtitles: FileSystemFileHandle[];
  step: number;
  interval: number;
  scan: boolean;
  close: () => void;
  next: (offset: number) => void;
}) {
  let canvas!: HTMLCanvasElement, video!: HTMLVideoElement;
  let scene: ReturnType<typeof mountScene> | undefined,
    scanner: ScanEngine | undefined;
  const lifetime = new AbortController();
  const [debug, setDebug] = createSignal(true);
  const [stats, setStats] = createSignal('');
  const [progress, setProgress] = createSignal(0);
  const [caption, setCaption] = createSignal('');
  let cues: SubtitleEntry[] = [];
  function updateCaption() {
    const time = phase === 'Playback' ? video.currentTime : keyPTS;
    setCaption(
      cues.find((cue) => cue.start <= time && time < cue.end)?.text ?? '',
    );
  }
  const [warning, setWarning] = createSignal('');
  const [stereo, setStereo] = createSignal(false);
  const [paused, setPaused] = createSignal(false);
  const [scan, setScan] = createSignal(props.scan);
  const [interval, setIntervalMs] = createSignal(props.interval);
  const [step, setStep] = createSignal(props.step);
  const url = URL.createObjectURL(props.file);
  let direction = 0,
    target = 0,
    keyPTS = -1,
    resume = 0,
    release = 0,
    shouldPlay = false;
  let timer: number | undefined,
    refresh: number,
    generation = 0;
  let pending: number | undefined;
  let drawn = 0,
    lastDrawn = -1;
  const times: number[] = [];
  let phase: 'Playback' | 'Scan' | 'Returning' = 'Playback';

  function update() {
    const now = performance.now();
    while (times.length && times[0]! <= now - 1000) times.shift();
    const position = phase === 'Playback' ? video.currentTime : target;
    updateCaption();
    setProgress(video.duration ? (100 * position) / video.duration : 0);
    setStats(
      [
        phase +
          ' · ' +
          (scan() ? '关键帧' : '原生 Seek') +
          ' · ' +
          (stereo() ? 'SBS 180°' : '2D') +
          (paused() ? ' · 暂停' : ''),
        '目标 ' +
          clock(position) +
          ' (' +
          position.toFixed(2) +
          's) / ' +
          clock(video.duration),
        '关键帧 ' +
          (keyPTS < 0 ? '—' : keyPTS.toFixed(3) + 's') +
          ' · ' +
          times.length +
          ' FPS · 累计 ' +
          drawn,
        '场景 ' +
          (scene?.fps() || 0).toFixed(0) +
          ' FPS · ' +
          step() +
          's / ' +
          interval() +
          'ms',
        '读取 ' +
          ms(scanner?.readMs ?? 0) +
          ' · 解码 ' +
          ms(scanner?.decodeMs ?? 0) +
          ' · 至纹理 ' +
          ms(scanner?.latency ?? 0) +
          ' ms',
        '请求 ' +
          (scanner?.depth ?? 0) +
          ' · 合并/跳过 ' +
          (scanner?.skipped ?? 0) +
          ' · 恢复 ' +
          ms(resume) +
          ' ms',
      ].join('\n'),
    );
  }
  function play() {
    void video.play().catch((e) => {
      if (e.name !== 'AbortError')
        setWarning('无法自动播放，请按空格或检查视频编码');
    });
  }
  function setMode(sbs: boolean) {
    setStereo(sbs);
    scene?.mode(sbs);
    if (phase === 'Playback' && video.paused) scene?.showVideo();
  }
  let uploadId = 0,
    nextTick = 0;
  function present(frame: VideoFrame) {
    const upload = ++uploadId;
    const pts = frame.timestamp,
      id = generation;
    scene!.showFrame(frame);
    scene!.afterDraw(() => {
      if (upload !== uploadId || id !== generation || lastDrawn === pts) return;
      lastDrawn = pts;
      keyPTS = pts / 1e6;
      drawn++;
      times.push(performance.now());
    });
  }
  function finish() {
    if (phase !== 'Scan') return;
    scanner?.cancel();
    phase = 'Returning';
    release = performance.now();
    generation++;
    // Only consume a PTS confirmed by afterDraw in this scan. A quick
    // tap with no rendered preview still seeks to the requested time.
    if (lastDrawn >= 0) target = lastDrawn / 1e6;
    lastDrawn = -1;
    video.currentTime = target;
    update();
  }
  function handoff() {
    // A new key press may supersede the seek before its events arrive.
    if (
      phase !== 'Returning' ||
      video.seeking ||
      video.error ||
      video.readyState < video.HAVE_CURRENT_DATA ||
      !scene?.showVideo()
    )
      return;
    const id = generation;
    phase = 'Playback';
    if (shouldPlay) play();
    scene.afterDraw(() => {
      if (id === generation) resume = performance.now() - release;
    });
    update();
  }
  function stop() {
    clearTimeout(timer);
    direction = 0;
    finish();
  }
  function fail(error: unknown) {
    if (lifetime.signal.aborted) return;
    stop();
    scanner?.dispose();
    scanner = undefined;
    setScan(false);
    setWarning(
      '关键帧不可用，已切到原生 Seek · ' +
        (error instanceof Error ? error.message : '解码失败'),
    );
  }
  function tick() {
    const base = phase === 'Scan' ? target : video.currentTime;
    const next = Math.min(
      Math.max(0, video.duration - 0.05),
      Math.max(0, base + direction * step()),
    );
    if (phase === 'Scan') {
      if (next !== target || keyPTS < 0) scanner?.request(next);
      target = next;
    } else if (video.seeking) pending = next;
    else video.currentTime = next;
    const now = performance.now();
    nextTick = Math.max(nextTick + interval(), now + 1);
    timer = window.setTimeout(tick, nextTick - now);
  }
  function start(sign: number) {
    if (
      !scene ||
      !Number.isFinite(video.duration) ||
      direction === sign ||
      video.error
    )
      return;
    clearTimeout(timer);
    if (scan()) {
      if (phase === 'Playback') {
        keyPTS = -1;
        resume = 0;
        shouldPlay = !video.paused;
        target = video.currentTime;
        video.pause();
      }
      pending = undefined;
      generation++;
      scanner?.cancel();
      phase = 'Scan';
      scanner ??= new ScanEngine(props.file, present, fail);
    }
    nextTick = performance.now();
    direction = sign;
    tick();
    update();
  }
  function key(e: KeyboardEvent) {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (k === 'arrowleft' || k === 'arrowright') {
      if (!e.repeat) start(k === 'arrowleft' ? -1 : 1);
    } else if (e.repeat) return;
    else if (k === 'escape' || k === 'q') props.close();
    else if (k === 'v') setMode(!stereo());
    else if (k === 'd') setDebug(!debug());
    else if (k === 'm') video.muted = !video.muted;
    else if (k === 'f')
      void (
        document.fullscreenElement
          ? document.exitFullscreen()
          : canvas.parentElement!.requestFullscreen()
      ).catch(() => {});
    else if (k === 'arrowup' || k === 'arrowdown')
      props.next(k === 'arrowup' ? -1 : 1);
    else if (
      k === 's' &&
      !direction &&
      phase === 'Playback' &&
      !video.seeking
    ) {
      setScan(!scan());
      setWarning('');
      keyPTS = -1;
    } else if (k === ' ') {
      if (phase !== 'Playback') shouldPlay = !shouldPlay;
      else if (video.paused) play();
      else video.pause();
    } else if (k === '[' || k === ']')
      setIntervalMs((n) =>
        Math.max(25, Math.min(1000, n + (k === '[' ? -10 : 10))),
      );
    else if (k === '-' || k === '=')
      setStep((n) => Math.max(1, Math.min(600, n + (k === '-' ? -1 : 1))));
    else return;
    e.preventDefault();
  }
  onMount(() => {
    const opts = { signal: lifetime.signal };
    try {
      scene = mountScene(canvas, video, lifetime.signal, 120);
    } catch {
      setWarning('WebGL 初始化失败');
      return;
    }
    window.addEventListener('keydown', key, opts);
    window.addEventListener(
      'keyup',
      (e) => {
        if (e.key === (direction > 0 ? 'ArrowRight' : 'ArrowLeft')) stop();
      },
      opts,
    );
    window.addEventListener('blur', stop, opts);
    window.addEventListener('resize', () => scene?.resize(), opts);
    video.addEventListener(
      'seeked',
      () => {
        if (phase === 'Returning') return handoff();
        if (phase !== 'Playback') return;
        if (pending !== undefined) {
          const t = pending;
          pending = undefined;
          video.currentTime = t;
        } else if (video.paused) scene?.showVideo();
      },
      opts,
    );
    video.addEventListener(
      'loadedmetadata',
      () => setMode(usesStereo(video.videoWidth, video.videoHeight)),
      opts,
    );
    // If a seek finishes before the first VideoTexture is initialized,
    // Babylon creates it on canplay before this listener runs.
    video.addEventListener('canplay', handoff, opts);
    video.addEventListener('pause', () => setPaused(true), opts);
    video.addEventListener('play', () => setPaused(false), opts);
    video.addEventListener(
      'error',
      () => {
        stop();
        setWarning('当前浏览器无法播放此文件，请检查格式和硬件解码支持');
      },
      opts,
    );
    void localSubtitles(props.file.name, props.subtitles, lifetime.signal).then(
      (entries) => {
        if (lifetime.signal.aborted) return;
        cues = entries;
        updateCaption();
      },
    );
    video.addEventListener('seeked', updateCaption, opts);
    video.src = url;
    play();
    refresh = window.setInterval(update, 150);
    canvas.focus();
  });
  onCleanup(() => {
    lifetime.abort();
    generation++;
    clearInterval(refresh);
    clearTimeout(timer);
    scanner?.dispose();
    scene?.dispose();
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  });
  return (
    <section class="viewer">
      <video
        ref={(el) => {
          video = el;
        }}
        hidden
        playsinline
      />
      <canvas
        ref={(el) => {
          canvas = el;
        }}
        tabIndex={0}
      />
      <Show when={caption()}>
        <div class="legacy-player-caption">{caption()}</div>
      </Show>
      <Show when={debug()}>
        <pre class="stats">{stats()}</pre>
        <div class="keys">
          ← → 扫描 · 空格 播放 · V 投影 · F 全屏 · S 扫描/原生 · [ ] 间隔 · − =
          步长 · D 面板 · Q 退出
        </div>
      </Show>
      <Show when={warning()}>
        <p class="warning">{warning()}</p>
      </Show>
      <button class="close" onClick={props.close} aria-label="退出播放">
        ×
      </button>
      <div
        class="bar"
        onClick={(e) => {
          if (
            !direction &&
            phase === 'Playback' &&
            Number.isFinite(video.duration)
          ) {
            pending = undefined;
            video.currentTime =
              (video.duration * e.offsetX) / e.currentTarget.clientWidth;
          }
        }}
      >
        <div style={{ width: progress() + '%' }} />
      </div>
    </section>
  );
}
