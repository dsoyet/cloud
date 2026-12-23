import { pick } from '../../lib/choose';
const button = document.querySelector('button')!;
window.addEventListener('message', (e) => {
  if (e.source !== opener || e.origin !== location.origin) return;
  const { kind, handle } = e.data;
  button.textContent =
    kind === 'directory'
      ? '选择本地目录'
      : kind === 'files'
        ? '选择视频'
        : '重新授权 · ' + handle.name;
  button.disabled = false;
  button.onclick = async () => {
    button.disabled = true;
    try {
      const value = await pick(kind, handle);
      opener.postMessage({ value }, location.origin);
    } catch (error) {
      opener.postMessage(
        { error: error instanceof Error ? error.name : 'Error' },
        location.origin,
      );
    }
  };
});
opener?.postMessage('ready', location.origin);
