import { isSubtitle } from '../lib/local-subtitles';
import {
  createSignal,
  Show,
  For,
  createEffect,
  onCleanup,
  type Accessor,
} from 'solid-js';
import App from './App';
import LocalPlayer from './LocalPlayer';
import { legacyPlayback } from '../lib/playback';
import {
  mounts,
  ROOT,
  localPage,
  mountFor,
  type Mount,
} from '../lib/local-provider';
import { observeCover, pauseCovers } from '../lib/local-covers';
import { CoverObserver } from './FileCard';
import type { FileItem } from '../lib/model';

import { choose } from '../lib/choose';
import { ask } from '../lib/embedded';
export default function Explorer(props: { url: Accessor<string> }) {
  const [roots, setRoots] = createSignal<Mount[]>([]);
  const [ready, setReady] = createSignal(false);
  const [error, setError] = createSignal('');
  const [current, setCurrent] = createSignal<File>();
  let serial = 0;
  let selected = 0;
  let subtitles: FileSystemFileHandle[] = [];
  let playlist: FileSystemFileHandle[] = [];
  let step!: HTMLInputElement,
    interval!: HTMLInputElement,
    scan!: HTMLInputElement;
  async function run(fn: () => Promise<void>) {
    setError('');
    try {
      await fn();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setError(
        e instanceof DOMException && e.name === 'PopupBlockedError'
          ? '请允许 Cloud115 打开授权窗口后重试。'
          : e instanceof DOMException && e.name === 'NotAllowedError'
            ? '没有只读权限，请重新授权。'
            : '无法打开，请检查目录、磁盘连接和浏览器权限。',
      );
    }
  }
  void run(async () => {
    setRoots(await mounts());
  }).finally(() => setReady(true));
  async function open(i: number) {
    const handle = playlist[i];
    if (!handle) return;
    const id = ++serial;
    const file = await handle.getFile();
    if (id !== serial) return;
    selected = i;
    setCurrent(file);
  }
  function play(file: FileItem, items: FileItem[]) {
    subtitles = file.localSubtitles ?? [];
    playlist = items.flatMap((item) => (item.local ? [item.local] : []));
    void run(() => open(playlist.indexOf(file.local!)));
  }
  async function files() {
    const handles = await choose('files');
    subtitles = handles.filter((h) => isSubtitle(h.name));
    playlist = handles.filter((h) => !isSubtitle(h.name));
    if (!playlist.length) {
      setError('请同时选择视频和同名字幕。');
      return;
    }
    await open(0);
  }
  async function add() {
    const handle = await choose('directory');
    for (const root of roots())
      if (await handle.isSameEntry(root.handle)) {
        setError('该目录已挂载为「' + root.name + '」。');
        return;
      }
    setRoots(
      await mounts({
        handle,
        cid: 'local:' + crypto.randomUUID(),
        name: handle.name,
      }),
    );
  }
  async function rename(root: Mount) {
    const name = (await ask('挂载显示名称', root.name))?.trim();
    if (name && name !== root.name) setRoots(await mounts({ ...root, name }));
  }
  async function remove(root: Mount) {
    if (await ask('移除挂载「' + root.name + '」？磁盘文件会保留。'))
      setRoots(await mounts(root.cid));
  }
  async function authorize(cid: string, retry: () => void) {
    const root = mountFor(roots(), cid);
    if (!root || (await choose('authorize', root.handle)) !== 'granted') {
      setError('未获只读权限，请检查浏览器设置。');
      return;
    }
    retry();
  }
  createEffect(() => pauseCovers(!!current()));
  onCleanup(() => {
    serial++;
    pauseCovers(false);
  });
  function number(el: HTMLInputElement, fallback: number) {
    return el.checkValidity() && Number.isFinite(el.valueAsNumber)
      ? el.valueAsNumber
      : fallback;
  }
  const local = {
    ready,
    playing: () => !!current(),
    play,
    list: (cid: string) => localPage(roots(), cid),
    roots,
    authorize: (cid: string, retry: () => void) =>
      void run(() => authorize(cid, retry)),
    controls: (cid: () => string) => (
      <>
        <Show when={error()}>
          <div role="alert">
            {error()}{' '}
            <button class="explorer-action" onClick={() => setError('')}>
              关闭
            </button>
          </div>
        </Show>
        <div
          class="mount-actions"
          style={{ display: cid() === ROOT ? 'flex' : 'none' }}
        >
          <button class="explorer-action" onClick={() => void run(add)}>
            ＋ 添加本地目录
          </button>
          <button class="explorer-action" onClick={() => void run(files)}>
            打开视频
          </button>
          <details>
            <summary>管理挂载（{roots().length}）</summary>
            <div class="mount-menu">
              <For each={roots()} fallback={<span>尚未添加本地目录</span>}>
                {(root) => (
                  <div>
                    <span title={root.handle.name}>{root.name}</span>
                    <button
                      class="explorer-action"
                      onClick={() => void run(() => rename(root))}
                    >
                      修改显示名称
                    </button>
                    <button
                      class="explorer-action"
                      onClick={() => void run(() => remove(root))}
                    >
                      移除挂载
                    </button>
                  </div>
                )}
              </For>
            </div>
          </details>
          <details>
            <summary>本地播放设置</summary>
            <div class="settings">
              <label>
                <input
                  ref={(el) => {
                    scan = el;
                  }}
                  type="checkbox"
                  checked
                />{' '}
                独立关键帧扫描
              </label>
              <label>
                步长{' '}
                <input
                  ref={(el) => {
                    step = el;
                  }}
                  type="number"
                  min="1"
                  max="600"
                  value={legacyPlayback.seekSeconds}
                />{' '}
                秒
              </label>
              <label>
                间隔{' '}
                <input
                  ref={(el) => {
                    interval = el;
                  }}
                  type="number"
                  min="25"
                  max="1000"
                  value={legacyPlayback.seekRepeatMs}
                />{' '}
                ms
              </label>
              <button
                onClick={() => {
                  step.value = '10';
                  interval.value = '80';
                }}
              >
                流畅档 · 12.5 帧/秒
              </button>
              <button
                onClick={() => {
                  step.value = String(legacyPlayback.seekSeconds);
                  interval.value = String(legacyPlayback.seekRepeatMs);
                }}
              >
                默认
              </button>
            </div>
          </details>
          <span>本地目录仅只读，不上传文件。</span>
        </div>
      </>
    ),
  };
  return (
    <>
      <CoverObserver.Provider value={observeCover}>
        <App url={props.url} local={local} />
      </CoverObserver.Provider>
      <Show when={current()} keyed>
        {(file) => (
          <LocalPlayer
            file={file}
            subtitles={subtitles}
            step={number(step, 60)}
            interval={number(interval, 150)}
            scan={scan.checked}
            close={() => {
              serial++;
              playlist = [];
              subtitles = [];
              setCurrent(undefined);
            }}
            next={(offset) => void run(() => open(selected + offset))}
          />
        )}
      </Show>
    </>
  );
}
