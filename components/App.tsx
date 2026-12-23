import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  Show,
  type Accessor,
  type JSX,
} from 'solid-js';
import { storage } from 'wxt/utils/storage';
import { ask, hostAction, embedded } from '../lib/embedded';
import { browser } from 'wxt/browser';
import { fetchFiles, genCovers, requestStats } from '../lib/api';
import { createCoverSources } from '../lib/cover-sources';
import {
  nativeFolder,
  normalizeColumns,
  playbackUrl,
  routeCid,
  visibleFiles,
  type FileItem,
  type PageData,
} from '../lib/model';
import Breadcrumb from './Breadcrumb';
import Grid from './Grid';
import Fullscreen from './Fullscreen';
import TreePanel from './TreePanel';
import OfficialPlayer from './OfficialPlayer';
import VideoPlayer from './VideoPlayer';

import { ROOT, cloud, type Mount } from '../lib/local-provider';
interface LocalBrowser {
  ready: Accessor<boolean>;
  playing: Accessor<boolean>;
  play: (file: FileItem, items: FileItem[]) => void;
  roots: Accessor<Mount[]>;
  list: (cid: string) => Promise<PageData>;
  authorize: (cid: string, retry: () => void) => void;
  controls: (cid: Accessor<string>) => JSX.Element;
}
const prefs = storage.defineItem('local:explorer-view', {
  fallback: { cid: '0', columns: 5 },
});
const rootFolder = { cid: '0', name: '根目录' };
const darkTheme = storage.defineItem('local:explorer-dark-theme', {
  fallback: false,
});

export default function App(props: {
  url: Accessor<string>;
  local?: LocalBrowser;
}) {
  const [shown, setShown] = createSignal(
    new URL(props.url()).hash !== '#cloud115-official',
  );
  const [cid, setCid] = createSignal(
    routeCid(props.url()) ?? (props.local ? ROOT : '0'),
  );
  const remote = () => /^\d+$/.test(cid());
  let savedCid = '0';
  const [offset, setOffset] = createSignal(0);
  const [cols, setCols] = createSignal(5);
  const [dark, setDark] = createSignal(false);
  let themeChanged = false;
  const [initialized, setInitialized] = createSignal(false);
  const [tree, setTree] = createSignal(false);
  const [fullscreen, setFullscreen] = createSignal(false);
  const [playerUrl, setPlayerUrl] = createSignal<string>();
  const [track, setTrack] = createSignal<{
    pickcode: string;
    name: string;
    cid: string;
  }>();
  const [making, setMaking] = createSignal(false);
  const [status, setStatus] = createSignal('');
  let nativeCid = routeCid(props.url()) ?? '0';

  void darkTheme
    .getValue()
    .then((value) => {
      if (!themeChanged) setDark(value === true);
    })
    .catch(() => {});

  void prefs
    .getValue()
    .then((value) => {
      if (/^\d{1,32}$/.test(value.cid)) {
        savedCid = value.cid;
        if (!props.local && !routeCid(props.url())) setCid(savedCid);
      }
      setCols(normalizeColumns(value.columns));
    })
    .catch(() => {})
    .finally(() => setInitialized(true));

  createEffect(() => {
    const next = routeCid(props.url()) ?? '0';
    if (next === nativeCid) return;
    nativeCid = next;
    setCid(next);
    setOffset(0);
    setPlayerUrl(undefined);
    setTrack(undefined);
  });
  const [data, { refetch }] = createResource<
    PageData,
    { cid: string; offset: number },
    boolean
  >(
    () =>
      initialized() &&
      shown() &&
      (!props.local || props.local.ready()) && {
        cid: cid(),
        offset: offset(),
        mounts: props.local && !remote() ? props.local.roots() : undefined,
      },
    (key, info) =>
      props.local && !/^\d+$/.test(key.cid)
        ? props.local.list(key.cid)
        : fetchFiles(key.cid, key.offset, undefined, info.refetching === true),
  );
  // Solid resources throw their error when read. The official UI remains available in either state.
  const page = () =>
    data.error || (props.local && data.loading) ? undefined : data();
  const files = createMemo(() => visibleFiles(page()?.data ?? []));
  const coverFor = createCoverSources(() =>
    !shown() || data.loading ? [] : files(),
  );
  const path = createMemo(() => {
    const folders = page()?.path ?? [];
    if (props.local) {
      const root = { cid: ROOT, name: '根目录' };
      if (!remote()) return folders.length ? folders : [root];
      return [root, cloud, ...folders.filter((f) => f.cid !== '0')];
    }
    return folders[0]?.cid === '0' ? folders : [rootFolder, ...folders];
  });

  function save() {
    if (remote()) savedCid = cid();
    void prefs
      .setValue({ cid: savedCid, columns: cols() })
      .catch(() => setStatus('无法保存 Explorer 设置。'));
  }
  function navigate(next: string) {
    setOffset(0);
    setCid(next);
    setStatus('');
    save();
  }
  function updateColumns(value: number) {
    setCols(normalizeColumns(value));
    save();
  }
  function toggleTheme() {
    themeChanged = true;
    const next = !dark();
    setDark(next);
    void darkTheme.setValue(next).catch(() => setStatus('无法保存主题设置。'));
  }
  function official() {
    if (embedded) {
      hostAction({ official: remote() ? cid() : nativeCid });
      return;
    }
    if (props.local) {
      window.open(
        nativeFolder(cid()) + '#cloud115-official',
        '_blank',
        'noopener',
      );
      return;
    }
    if (cid() !== nativeCid)
      location.assign(nativeFolder(cid()) + '#cloud115-official');
    else setShown(false);
  }
  function play(file: FileItem) {
    if (file.local && props.local) return props.local.play(file, files());
    if (file.pc && playbackUrl(file.pc)) {
      setTrack({ pickcode: file.pc, name: file.n, cid: cid() });
    } else official();
  }
  async function makeCovers() {
    if (making() || !(await ask('为当前页最多 5 个视频提交封面生成请求？')))
      return;
    const here = cid();
    const index = offset();
    setMaking(true);
    setStatus('正在提交封面请求…');
    try {
      const { generated, failed } = await genCovers(here, index);
      if (here === cid() && index === offset()) {
        setStatus(
          failed
            ? '封面服务中断，已提交 ' + generated + ' 个。'
            : '已提交 ' + generated + ' 个封面请求。',
        );
        if (generated) await refetch();
      }
    } catch {
      setStatus('封面任务失败，请确认网盘登录状态。');
    } finally {
      setMaking(false);
    }
  }

  return (
    <Show
      when={shown()}
      fallback={
        <button
          class="open-explorer explorer-theme"
          data-theme={dark() ? 'dark' : 'light'}
          onClick={() => setShown(true)}
        >
          打开 Explorer
        </button>
      }
    >
      <section
        id="explorer-root"
        aria-label="Cloud115 Explorer"
        class="explorer-theme flex flex-col"
        data-theme={dark() ? 'dark' : 'light'}
      >
        <Show when={!fullscreen()}>
          <header class="explorer-toolbar" aria-label="Explorer 导航栏">
            <Show when={props.local}>
              <button
                class="explorer-action"
                aria-label="打开目录树"
                aria-haspopup="dialog"
                aria-expanded={tree()}
                onClick={() => setTree(!tree())}
              >
                ☰
              </button>
            </Show>
            <Breadcrumb
              path={path()}
              navigate={navigate}
              onRootClick={() => (props.local ? navigate(ROOT) : setTree(true))}
              unified={!!props.local}
              treeOpen={tree()}
            />
            <div class="explorer-toolbar-actions">
              <span
                class="explorer-request-count"
                title={`115 接口请求 ${requestStats().api} · 封面下载请求 ${requestStats().cover} · 本地封面命中 ${requestStats().hits}（本页）`}
              >
                📡 {requestStats().api + requestStats().cover} · 缓存{' '}
                {requestStats().hits}
              </span>
              <div
                class="explorer-density"
                role="group"
                aria-label="缩略图大小"
              >
                <button
                  type="button"
                  class="explorer-action"
                  aria-label="减少列数"
                  disabled={cols() <= 2}
                  onClick={() => updateColumns(cols() - 1)}
                >
                  −
                </button>
                <input
                  type="range"
                  aria-label="缩略图列数"
                  min="2"
                  max="10"
                  value={cols()}
                  onInput={(event) =>
                    updateColumns(event.currentTarget.valueAsNumber)
                  }
                />
                <button
                  type="button"
                  class="explorer-action"
                  aria-label="增加列数"
                  disabled={cols() >= 10}
                  onClick={() => updateColumns(cols() + 1)}
                >
                  +
                </button>
                <span>{cols()}列</span>
              </div>
              <button
                class="explorer-action"
                onClick={() => void refetch(true)}
              >
                刷新
              </button>
              <button type="button" class="explorer-action" onClick={official}>
                115 官方界面
              </button>
              <button
                type="button"
                class="explorer-action"
                onClick={() =>
                  void browser.runtime
                    .sendMessage({ type: 'prg:open-settings' })
                    .catch(() => {})
                }
              >
                PRG 设置
              </button>
              <Show
                when={
                  remote() &&
                  files().some((file) => file.iv === 1 && file.ec === 0)
                }
              >
                <button
                  type="button"
                  class="explorer-action"
                  disabled={making()}
                  onClick={() => void makeCovers()}
                >
                  生成视频封面
                </button>
              </Show>
              <button
                type="button"
                class="explorer-action explorer-theme-toggle"
                aria-label="深色主题"
                aria-pressed={dark()}
                title={dark() ? '切换浅色主题' : '切换深色主题'}
                onClick={toggleTheme}
              >
                <span aria-hidden="true">{dark() ? '☀' : '☾'}</span>
              </button>
            </div>
          </header>
        </Show>
        {props.local?.controls(cid)}
        <div class="explorer-file-scroll flex-1 overflow-auto p-4">
          <Show
            when={!data.error}
            fallback={
              <div class="grid gap-3">
                <p role="alert">
                  {remote()
                    ? '未能读取当前目录。请在官方界面确认登录，或返回根目录。'
                    : '无法读取本地目录，请重新授权或检查磁盘连接。'}
                </p>
                <div class="flex gap-2">
                  <Show when={!remote() && cid() !== ROOT}>
                    <button
                      class="explorer-action"
                      onClick={() =>
                        props.local?.authorize(cid(), () => void refetch(true))
                      }
                    >
                      重新授权
                    </button>
                  </Show>
                  <button
                    class="explorer-action"
                    onClick={() => void refetch()}
                  >
                    重试
                  </button>
                  <button
                    class="explorer-action"
                    onClick={() => navigate(props.local ? ROOT : '0')}
                  >
                    根目录
                  </button>
                </div>
              </div>
            }
          >
            <Show when={page()} fallback={<p role="status">正在读取目录…</p>}>
              <Show when={files().length === 0}>
                <p>
                  此页没有目录或视频。
                  {remote() && '其他文件可在 115 官方界面查看。'}
                </p>
              </Show>
              <Grid
                files={files()}
                coverFor={coverFor}
                cols={cols()}
                onFolderClick={navigate}
                onPlay={play}
                onPageChange={setOffset}
                offset={offset()}
                total={remote() ? (page()?.count ?? 0) : 0}
              />
            </Show>
          </Show>
        </div>
        <div role="status" class="explorer-status">
          {status()}
        </div>
        <Fullscreen
          files={files()}
          coverFor={coverFor}
          onToggle={setFullscreen}
          keyboardDisabled={Boolean(
            playerUrl() || track() || props.local?.playing(),
          )}
        />
        <Show when={tree()}>
          <TreePanel
            local={props.local?.list}
            onNavigate={(next) => {
              navigate(next);
              setTree(false);
            }}
            onClose={() => setTree(false)}
          />
        </Show>
        <Show when={playerUrl()} keyed>
          {(url) => (
            <OfficialPlayer url={url} onClose={() => setPlayerUrl(undefined)} />
          )}
        </Show>
        <Show when={track()} keyed>
          {(file) => (
            <VideoPlayer
              {...file}
              onClose={() => setTrack(undefined)}
              onOfficial={(pickcode) => {
                setTrack(undefined);
                if (embedded) hostAction({ play: pickcode });
                else if (props.local)
                  window.open(playbackUrl(pickcode), '_blank', 'noopener');
                else setPlayerUrl(playbackUrl(pickcode));
              }}
            />
          )}
        </Show>
      </section>
    </Show>
  );
}
