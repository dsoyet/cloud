import { browser } from 'wxt/browser';
import { generate, list, thumbnail } from '../lib/backend';
import { fileRoute } from '../lib/model';
import { readSubtitle, readVideo } from '../lib/playback';

export default defineBackground(() => {
  let covering = false;
  browser.runtime.onMessage.addListener((raw: unknown, sender, reply) => {
    if (
      sender.id !== browser.runtime.id ||
      !sender.tab ||
      !sender.url ||
      !fileRoute(sender.url) ||
      typeof raw !== 'object' ||
      raw === null ||
      !('type' in raw)
    )
      return;
    const msg = raw as Record<string, unknown>;
    let operation: Promise<unknown>;
    try {
      if (
        typeof msg.pickcode === 'string' &&
        (msg.type === 'explorer:video' || msg.type === 'explorer:subtitle')
      ) {
        operation =
          msg.type === 'explorer:video'
            ? readVideo(msg.pickcode)
            : readSubtitle(msg.pickcode);
      } else if (
        msg.type === 'explorer:list' &&
        typeof msg.cid === 'string' &&
        typeof msg.offset === 'number' &&
        typeof msg.limit === 'number'
      ) {
        operation = list(msg.cid, msg.offset, msg.limit);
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
        operation = generate(msg.cid, msg.offset).finally(() => {
          covering = false;
        });
      } else if (
        msg.type === 'explorer:image' &&
        typeof msg.url === 'string' &&
        msg.url.length < 2048
      ) {
        operation = thumbnail(msg.url);
      } else return;
    } catch {
      reply({ error: '无效的 Explorer 请求。' });
      return;
    }
    void operation.then(
      (value) => reply({ value }),
      (error: unknown) => {
        reply({
          error:
            error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
              ? error.message
              : '无法连接 115，请检查登录状态或网络后重试。',
        });
      },
    );
    return true;
  });
});
