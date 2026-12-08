export interface PrgConfig {
  enabled: boolean;
  endpoint: string;
  providerId: string;
}

const localEndpoint = 'ws://127.0.0.1:18765/ws';
const cloudEndpoint = 'ws://192.168.64.1:18765/ws';

function defaultConnection(): PrgConfig {
  return {
    enabled: true,
    endpoint: cloudEndpoint,
    providerId: 'cloud115.' + crypto.randomUUID().replaceAll('-', ''),
  };
}

export const statusKey = 'prgConnection';
export const alarmName = 'prgReconnect';

export function validUri(value: string) {
  return value.length <= 200 && /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/.test(value);
}

export function validConfig(config: PrgConfig) {
  try {
    const url = new URL(config.endpoint);
    const [a, b] = url.hostname.split('.').map(Number);
    return (
      (url.protocol === 'ws:' || url.protocol === 'wss:') &&
      /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/ws' &&
      (url.hostname === '127.0.0.1' ||
        a === 10 ||
        (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
        (a === 192 && b === 168)) &&
      config.providerId.length <= 130 &&
      validUri(config.providerId)
    );
  } catch {
    return false;
  }
}

function connectionSettings(value: PrgConfig): PrgConfig {
  return {
    enabled: value.enabled === true,
    endpoint: value.endpoint,
    providerId: value.providerId,
  };
}

// Extension-origin IndexedDB is shared by options and the service worker.
// The content scripts run with the page's database origin.
async function settings<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('cloud115-prg', 3);
    open.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion === 0) {
        open.result
          .createObjectStore('settings')
          .put(defaultConnection(), 'connection');
        return;
      }
      const store = open.transaction!.objectStore('settings');
      const previous = store.get('connection');
      previous.onsuccess = () => {
        const migrated = defaultConnection();
        const old = previous.result as Partial<PrgConfig> | undefined;
        if (old?.providerId && validUri(old.providerId))
          migrated.providerId = old.providerId;
        if (old?.endpoint && old.endpoint !== localEndpoint) {
          migrated.endpoint = old.endpoint;
          migrated.enabled = old.enabled === true;
          if (!validConfig(migrated)) migrated.endpoint = cloudEndpoint;
        }
        store.put(migrated, 'connection');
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
  return (await settings('readonly', (store) =>
    store.get('connection'),
  )) as PrgConfig;
}

export async function saveConfig(config: PrgConfig) {
  const next = connectionSettings(config);
  if (!validConfig(next))
    throw new Error('请检查本机 WebSocket 地址和 Provider 标识。');
  await settings('readwrite', (store) => store.put(next, 'connection'));
}
