import { browser } from 'wxt/browser';
import { generate, queuedList } from '../lib/backend';
import { thumbnail } from '../lib/cover-cache';
import { fileRoute } from '../lib/model';
import { readSubtitle, readVideo } from '../lib/playback';
import { startPrg } from '../lib/prg/background';

export default defineBackground(() => {
  startPrg();
  const openLocal = () =>
    browser.tabs.create({ url: browser.runtime.getURL('/local.html') });
  browser.action.onClicked.addListener(() => {
    void openLocal();
  });
  let covering = false;
  browser.runtime.onMessage.addListener((raw: unknown, sender, reply) => {
    if (
      sender.id !== browser.runtime.id ||
      !sender.tab ||
      !sender.url ||
      (!fileRoute(sender.url) &&
        sender.url.split('#')[0] !== browser.runtime.getURL('/local.html')) ||
      typeof raw !== 'object' ||
      raw === null ||
      !('type' in raw)
    )
      return;
    const msg = raw as Record<string, unknown>;
    // Only the matching isolated content script can return this challenge to its own frame.
    if (
      msg.type === 'explorer:attach' &&
      sender.tab.id != null &&
      sender.url.startsWith(browser.runtime.getURL('/local.html') + '#')
    ) {
      void browser.tabs.sendMessage(sender.tab.id, msg).catch(() => {});
      return;
    }
    if (msg.type === 'prg:open-settings') {
      void browser.runtime.openOptionsPage().then(
        () => reply(true),
        () => reply(false),
      );
      return true;
    }
    let network = 0;
    const countedFetch: typeof fetch = (input, options) => {
      network++;
      return fetch(input, options);
    };
    let operation: Promise<unknown>;
    try {
      if (
        typeof msg.pickcode === 'string' &&
        (msg.type === 'explorer:video' || msg.type === 'explorer:subtitle')
      ) {
        operation =
          msg.type === 'explorer:video'
            ? readVideo(msg.pickcode, countedFetch)
            : readSubtitle(msg.pickcode, countedFetch);
      } else if (
        msg.type === 'explorer:list' &&
        typeof msg.cid === 'string' &&
        typeof msg.offset === 'number' &&
        typeof msg.limit === 'number'
      ) {
        operation = queuedList(msg.cid, msg.offset, msg.limit, countedFetch);
      } else if (
        msg.type === 'explorer:covers' &&
        typeof msg.cid === 'string' &&
        typeof msg.offset === 'number'
      ) {
        if (covering) {
          reply({ error: '已有封面任务正在运行。' });
          return;
        }
        covering = true;
        operation = generate(msg.cid, msg.offset, countedFetch).finally(() => {
          covering = false;
        });
      } else if (
        msg.type === 'explorer:image' &&
        typeof msg.fid === 'string' &&
        typeof msg.url === 'string' &&
        typeof msg.load === 'boolean'
      ) {
        operation = thumbnail(msg.fid, msg.url, msg.load, countedFetch);
      } else return;
    } catch {
      reply({ error: '无效的 Explorer 请求。' });
      return;
    }
    void operation.then(
      (value) => reply({ value, network }),
      (error: unknown) => {
        reply({
          error:
            error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
              ? error.message
              : '无法连接 115，请检查登录状态或网络后重试。',
          network,
        });
      },
    );
    return true;
  });
});
