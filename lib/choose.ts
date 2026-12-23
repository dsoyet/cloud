import { extensions, picker, type Mount } from './local-provider';
type Directory = Mount['handle'];
type Choice = 'files' | 'directory' | 'authorize';
export async function pick(kind: Choice, handle?: Directory) {
  if (kind === 'directory') return picker.showDirectoryPicker({ mode: 'read' });
  if (kind === 'files')
    return picker.showOpenFilePicker({
      multiple: true,
      types: [
        {
          description: '视频及同名字幕',
          accept: {
            'video/*': extensions,
            'application/octet-stream': ['.srt', '.subtrans'],
          },
        },
      ],
    });
  return handle!.requestPermission({ mode: 'read' });
}
export function choose(kind: 'directory'): Promise<Directory>;
export function choose(kind: 'files'): Promise<FileSystemFileHandle[]>;
export function choose(
  kind: 'authorize',
  handle: Directory,
): Promise<PermissionState>;
export async function choose(
  kind: Choice,
  handle?: Directory,
): Promise<Awaited<ReturnType<typeof pick>>> {
  if (window === top) return pick(kind, handle);
  const popup = window.open(
    'picker.html',
    '_blank',
    'popup,width=430,height=200',
  );
  if (!popup) throw new DOMException('授权窗口被拦截', 'PopupBlockedError');
  // Same-extension structured clone. No Chrome JSON messages or website storage.
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const { signal } = controller;
    function end() {
      clearInterval(timer);
      controller.abort();
      popup?.close();
    }
    function cancel() {
      end();
      reject(new DOMException('取消', 'AbortError'));
    }
    const timer = setInterval(() => {
      if (popup.closed) cancel();
    }, 400);
    window.addEventListener('pagehide', cancel, { signal });
    window.addEventListener(
      'message',
      (e) => {
        if (e.source !== popup || e.origin !== location.origin) return;
        if (e.data === 'ready') {
          popup.postMessage({ kind, handle }, location.origin);
          return;
        }
        end();
        if (e.data.error) reject(new DOMException('选择失败', e.data.error));
        else resolve(e.data.value);
      },
      { signal },
    );
  });
}
