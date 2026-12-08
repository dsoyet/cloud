import { browser } from 'wxt/browser';
import { createConnection } from './client';
import { alarmName, loadConfig, statusKey } from './config';

export function startPrg() {
  const connection = createConnection(
    browser.runtime.getManifest().version,
    (status) => {
      void browser.storage.local.set({ [statusKey]: status }).catch(() => {});
    },
  );
  let generation = 0;
  function configure() {
    const current = ++generation;
    return loadConfig()
      .then(async (config) => {
        if (current !== generation) return;
        connection.configure(config);
        if (config.enabled)
          await browser.alarms.create(alarmName, { periodInMinutes: 0.5 });
        else await browser.alarms.clear(alarmName);
      })
      .catch((error: unknown) => {
        if (current !== generation) return;
        void browser.storage.local
          .set({
            [statusKey]: {
              state: 'waiting',
              error:
                error instanceof Error
                  ? '无法启动 PRG：' + error.message
                  : '无法启动 PRG。',
            },
          })
          .catch(() => {});
      });
  }
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === alarmName) connection.wake();
  });
  browser.runtime.onStartup.addListener(() => void configure());
  browser.runtime.onInstalled.addListener(() => void configure());
  browser.runtime.onMessage.addListener((message, sender, reply) => {
    if (
      message?.type !== 'prg:configure' ||
      sender.id !== browser.runtime.id ||
      sender.url !== browser.runtime.getURL('/options.html')
    )
      return;
    void configure().then(() => reply(true));
    return true;
  });
  void configure();
}
