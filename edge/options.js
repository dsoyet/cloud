/* global chrome */
const input = document.querySelector('#provider');
const status = document.querySelector('[role="status"]');
chrome.storage.local.get('providerId').then(({ providerId }) => {
  input.value = providerId ?? '';
});
document.querySelector('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const providerId = input.value.trim();
  if (providerId && !/^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/.test(providerId)) {
    status.textContent = '请输入有效的 Provider ID。';
    return;
  }
  try {
    await chrome.storage.local.set({ providerId });
    status.textContent = '已保存。';
  } catch {
    status.textContent = '保存失败。';
  }
});
