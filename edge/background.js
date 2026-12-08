/* global chrome */

const menuId = 'cloud115-magnet';
const endpoint = 'ws://192.168.64.1:18765/ws';
let active = false;

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: menuId,
    title: '发送磁力链接到 115 网盘',
    contexts: ['link'],
  });
});

function submit(url, providerId) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint, 'wamp.2.json');
    let sent = false;
    const uncertain = '浏览器未确认提交结果。请先检查 115 离线任务。';
    const finish = (error) => {
      clearTimeout(timer);
      socket.onclose = null;
      socket.close();
      if (error) reject(new Error(error));
      else resolve();
    };
    const timer = setTimeout(
      () =>
        finish(sent ? uncertain : '连接超时。检查 WireGuard 和 115 浏览器。'),
      15000,
    );
    socket.onopen = () =>
      socket.send(JSON.stringify([1, 'prg', { roles: { caller: {} } }]));
    socket.onclose = () =>
      finish(sent ? uncertain : '无法连接服务。检查 WireGuard 和 115 浏览器。');
    socket.onmessage = (event) => {
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return finish(sent ? uncertain : '网关返回无效。');
      }
      if (frame[0] === 2) {
        socket.send(JSON.stringify([48, 1, {}, 'prg.provider.list']));
      } else if (frame[0] === 50 && frame[1] === 1) {
        const peers = frame[3]?.[0]?.providers?.filter(
          (peer) =>
            peer.provider_type === 'cloud115' &&
            peer.capabilities?.includes('offline.add') &&
            /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/.test(peer.provider_id),
        );
        const target = providerId
          ? peers?.find((peer) => peer.provider_id === providerId)
          : peers?.length === 1
            ? peers[0]
            : undefined;
        if (!target)
          return finish(
            peers?.length > 1 && !providerId
              ? '多个 115 浏览器在线。请在扩展选项中填写目标 Provider ID。'
              : '目标 115 浏览器未连接或不支持离线下载。',
          );
        socket.send(
          JSON.stringify([
            48,
            2,
            {},
            'prg.provider.' + target.provider_id + '.offline.add',
            [],
            { url },
          ]),
        );
        sent = true;
      } else if (
        frame[0] === 50 &&
        frame[1] === 2 &&
        frame[3]?.[0]?.ok === true
      ) {
        finish();
      } else if (frame[0] === 8 || frame[0] === 3 || frame[0] === 6) {
        finish(
          sent &&
            ['prg.error.timeout', 'prg.error.outcome_unknown'].includes(
              frame[4],
            )
            ? uncertain
            : '提交失败。检查浏览器登录、连接与离线任务额度。',
        );
      }
    };
  });
}

async function display(text, badge) {
  await chrome.action.setTitle({ title: text });
  await chrome.action.setBadgeText({ text: badge });
}

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== menuId || active) return;
  const url = info.linkUrl;
  if (!url || url.length > 4096 || !url.toLowerCase().startsWith('magnet:?')) {
    await display('请选择有效的磁力链接。', '!');
    return;
  }
  active = true;
  try {
    await display('正在提交到 115 网盘', '…');
    const { providerId } = await chrome.storage.local.get('providerId');
    await submit(url, providerId);
    await display('已提交 115 离线下载', 'OK');
  } catch (error) {
    await display(
      error instanceof Error ? error.message : '115 提交失败。',
      '!',
    );
  } finally {
    active = false;
  }
});
