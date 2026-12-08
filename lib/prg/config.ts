export interface PrgConfig {
  enabled: boolean;
  endpoint: string;
  realm: string;
  providerId: string;
  hostId: string;
  authId: string;
  secret: string;
}

export const defaults: PrgConfig = {
  enabled: false,
  endpoint: 'ws://127.0.0.1:18765/ws',
  realm: 'prg',
  providerId: '',
  hostId: '',
  authId: '',
  secret: '',
};

export const statusKey = 'prgConnection';
export const alarmName = 'prgReconnect';

export function validUri(value: string) {
  return value.length <= 200 && /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/.test(value);
}

export function validConfig(config: PrgConfig) {
  const port = /^ws:\/\/127\.0\.0\.1:(\d{1,5})\/ws$/.exec(config.endpoint);
  return (
    !!port &&
    Number(port[1]) > 0 &&
    Number(port[1]) <= 65535 &&
    validUri(config.realm) &&
    config.providerId.length <= 130 &&
    validUri(config.providerId) &&
    validUri(config.hostId) &&
    validUri(config.authId) &&
    /^[\x21-\x7e]{32,256}$/.test(config.secret)
  );
}

// Extension-origin IndexedDB is shared by options and the service worker.
// The content scripts run with the page's database origin.
async function settings<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('cloud115-prg', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('settings');
    open.onerror = () => reject(new Error('无法打开 PRG 配置。'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('settings', mode);
      const query = operation(tx.objectStore('settings'));
      tx.oncomplete = () => {
        db.close();
        resolve(query.result);
      };
      tx.onabort = () => {
        db.close();
        reject(new Error('无法读写 PRG 配置。'));
      };
    };
  });
}

export async function loadConfig(): Promise<PrgConfig> {
  return {
    ...defaults,
    ...(await settings('readonly', (store) => store.get('connection'))),
  };
}

export async function saveConfig(config: PrgConfig) {
  if (config.enabled && !validConfig(config))
    throw new Error('请检查本机 WebSocket 地址、标识和认证密钥。');
  await settings('readwrite', (store) => store.put(config, 'connection'));
}
