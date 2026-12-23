import { browser } from 'wxt/browser';
import { readLegacyCover } from './legacy-cover-cache';

export const embedded = window !== top;
let host: MessagePort;
export function connectHost(setUrl: (url: string) => void, start: () => void) {
  const challenge = crypto.randomUUID();
  function receive(e: MessageEvent) {
    if (
      e.source !== parent ||
      e.origin !== 'https://115.com' ||
      e.data?.challenge !== challenge ||
      !e.ports[0]
    )
      return;
    window.removeEventListener('message', receive);
    host = e.ports[0];
    host.onmessage = (event) => setUrl(event.data);
    setUrl(e.data.url);
    start();
  }
  window.addEventListener('message', receive);
  void browser.runtime
    .sendMessage({
      type: 'explorer:attach',
      id: location.hash.slice(1),
      challenge,
    })
    .catch(() => {});
}

export function hostAction(action: { official: string } | { play: string }) {
  host.postMessage(action);
}
export function legacyImage(fid: string): Promise<string | undefined> {
  if (!embedded) return readLegacyCover(fid);
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    function done(value?: string) {
      clearTimeout(timer);
      port1.close();
      resolve(value);
    }
    const timer = setTimeout(done, 3000);
    port1.onmessage = (e) => done(e.data);
    host.postMessage({ fid }, [port2]);
  });
}

// Cross-origin frames cannot use browser prompt/confirm.
export async function ask(label: string, initial?: string) {
  if (!embedded)
    return initial === undefined
      ? confirm(label)
        ? 'ok'
        : null
      : prompt(label, initial);
  const dialog = document.createElement('dialog');
  dialog.className = 'explorer-theme';
  const form = document.createElement('form');
  form.method = 'dialog';
  const input = document.createElement('input');
  form.append(label);
  if (initial !== undefined) {
    input.value = initial;
    form.append(input);
  }
  for (const [value, text] of [
    ['ok', '确定'],
    ['cancel', '取消'],
  ] as const) {
    const button = document.createElement('button');
    button.value = value;
    button.textContent = text;
    button.className = 'explorer-action';
    form.append(button);
  }
  dialog.append(form);
  document.body.append(dialog);
  return new Promise<string | null>((resolve) => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(
        dialog.returnValue === 'ok'
          ? initial === undefined
            ? 'ok'
            : input.value
          : null,
      );
    };
    dialog.showModal();
    input.select();
  });
}
