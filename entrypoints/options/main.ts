import { browser } from 'wxt/browser';
import { loadConfig, saveConfig, statusKey } from '../../lib/prg/config';
import type { ConnectionState } from '../../lib/prg/client';
import './style.css';

const fields = [
  'endpoint',
  'realm',
  'providerId',
  'hostId',
  'authId',
  'secret',
] as const;
const input = (key: string) =>
  document.querySelector<HTMLInputElement>('#' + key)!;
const text = (key: string, value: string) => {
  document.getElementById(key)!.textContent = value;
};
const labels = {
  disabled: '已禁用',
  connecting: '正在连接',
  connected: '已连接',
  waiting: '等待重连',
};
const form = document.querySelector<HTMLFormElement>('#settings')!;
const submit = form.querySelector('button')!;

function render(status?: ConnectionState) {
  text('status', '当前连接状态：' + (status ? labels[status.state] : '未连接'));
  text('error', status?.error ?? '');
}

text('origin', 'chrome-extension://' + browser.runtime.id);
submit.disabled = true;
void loadConfig()
  .then((config) => {
    input('enabled').checked = config.enabled;
    for (const key of fields) input(key).value = config[key];
    submit.disabled = false;
  })
  .catch(() => text('feedback', '无法加载配置。'));

void browser.storage.local
  .get(statusKey)
  .then((values) => render(values[statusKey] as ConnectionState));
browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && statusKey in changes)
    render(changes[statusKey]?.newValue as ConnectionState);
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  submit.disabled = true;
  text('feedback', '');
  void saveConfig({
    enabled: input('enabled').checked,
    endpoint: input('endpoint').value.trim(),
    realm: input('realm').value.trim(),
    providerId: input('providerId').value.trim(),
    hostId: input('hostId').value.trim(),
    authId: input('authId').value.trim(),
    secret: input('secret').value.trim(),
  })
    .then(async () => {
      await browser.runtime.sendMessage({ type: 'prg:configure' });
      text('feedback', '已保存');
    })
    .catch((error: unknown) => {
      text(
        'feedback',
        error instanceof Error ? error.message : '无法保存配置。',
      );
    })
    .finally(() => {
      submit.disabled = false;
    });
});
