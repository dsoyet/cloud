export interface PrgConfig {
  enabled: boolean;
  endpoint: string;
  providerId: string;
}

export const defaults: PrgConfig = {
  enabled: false,
  endpoint: 'ws://127.0.0.1:18765/ws',
  providerId: 'cloud115.cs64',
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
    config.providerId.length <= 130 &&
    validUri(config.providerId)
  );
}

function connectionSettings(value?: Partial<PrgConfig>): PrgConfig {
  return {
    enabled: value?.enabled === true,
    endpoint: value?.endpoint || defaults.endpoint,
    providerId: value?.providerId || defaults.providerId,
  };
}

// Extension-origin IndexedDB is shared by options and the service worker.
// The content scripts run with the page's database origin.
async function settings<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('cloud115-prg', 2);
    open.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion === 0) {
        open.result.createObjectStore('settings');
        return;
      }
      const store = open.transaction!.objectStore('settings');
      const previous = store.get('connection');
      previous.onsuccess = () => {
        if (previous.result)
          store.put(connectionSettings(previous.result), 'connection');
      };
    };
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
  return connectionSettings(
    await settings('readonly', (store) => store.get('connection')),
  );
}

export async function saveConfig(config: PrgConfig) {
  const next = connectionSettings(config);
  if (!validConfig(next))
    throw new Error('请检查本机 WebSocket 地址和 Provider 标识。');
  await settings('readwrite', (store) => store.put(next, 'connection'));
}
