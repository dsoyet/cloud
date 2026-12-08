import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('Edge chooses the configured 115 Provider without sending to other browsers', async () => {
  const program = await readFile(
    new URL('../edge/background.js', import.meta.url),
    'utf8',
  );
  const menus: Record<string, unknown>[] = [];
  const messages: unknown[][] = [];
  const badges: string[] = [];
  let click:
    | ((info: { menuItemId: string; linkUrl: string }) => Promise<void>)
    | undefined;
  class Socket {
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    constructor(endpoint: string, protocol: string) {
      assert.equal(endpoint, 'ws://192.168.64.1:18765/ws');
      assert.equal(protocol, 'wamp.2.json');
      queueMicrotask(() => this.onopen?.());
    }
    send(value: string) {
      const frame = JSON.parse(value) as unknown[];
      messages.push(frame);
      const providers = ['cloud115.other', 'cloud115.preferred'].map(
        (provider_id) => ({
          provider_id,
          provider_type: 'cloud115',
          capabilities: ['offline.add'],
        }),
      );
      const result =
        frame[0] === 1
          ? [2, 1, {}]
          : frame[1] === 1
            ? [50, 1, {}, [{ providers }]]
            : [50, 2, {}, [{ ok: true }]];
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(result) }));
    }
    close() {}
  }
  runInNewContext(program, {
    WebSocket: Socket,
    setTimeout,
    clearTimeout,
    chrome: {
      runtime: {
        onInstalled: { addListener: (install: () => void) => install() },
      },
      contextMenus: {
        create: (menu: Record<string, unknown>) => menus.push(menu),
        onClicked: {
          addListener: (callback: typeof click) => {
            click = callback;
          },
        },
      },
      storage: {
        local: { get: async () => ({ providerId: 'cloud115.preferred' }) },
      },
      action: {
        setTitle: async () => {},
        setBadgeText: async ({ text }: { text: string }) => badges.push(text),
      },
    },
  });
  assert.equal(menus[0]?.id, 'cloud115-magnet');
  assert.ok(click);
  const link = 'magnet:?xt=urn:btih:' + 'a'.repeat(40);
  await click({ menuItemId: 'cloud115-magnet', linkUrl: link });
  assert.equal(messages[2]?.[3], 'prg.provider.cloud115.preferred.offline.add');
  assert.deepEqual(messages[2]?.[5], { url: link });
  assert.equal(badges.at(-1), 'OK');
});
