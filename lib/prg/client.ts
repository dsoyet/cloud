import { validConfig, type PrgConfig } from './config';
import { capabilities, createHandlers, PrgError } from './handlers';

export interface ConnectionState {
  state: 'disabled' | 'connecting' | 'connected' | 'waiting';
  error: string;
}

type Wire = unknown[];
type Subscription = (args: unknown[]) => void;
const protocol = 'wamp.2.json';
const protocolVersion = 1;
const maxBytes = 1536 * 1024;
const encoder = new TextEncoder();

function dict(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function numberId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function createConnection(
  version: string,
  report: (state: ConnectionState) => void,
  subscriptions: ReadonlyMap<string, Subscription> = new Map(),
) {
  let config: PrgConfig | undefined;
  let stop: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 0;

  function start() {
    if (stop || retry || !config?.enabled) return;
    const cfg = config;
    if (!validConfig(cfg)) {
      report({ state: 'waiting', error: 'PRG 配置无效。' });
      return;
    }

    const socket = new WebSocket(cfg.endpoint, protocol);
    const lifetime = new AbortController();
    const pending = new Map<number, (frame: Wire) => void>();
    const methods = new Map<number, (typeof capabilities)[number]>();
    const topics = new Map<number, Subscription>();
    const instance = crypto.randomUUID().replaceAll('-', '_');
    let request = 0;
    let phase = 'hello';
    let calls = 0;
    let lastMessage = Date.now();
    let error = '与 Gateway 的连接已中断';
    const send = (message: Wire) => {
      if (lifetime.signal.aborted || socket.readyState !== WebSocket.OPEN)
        return false;
      const text = JSON.stringify(message);
      if (encoder.encode(text).length > maxBytes) return false;
      if (socket.bufferedAmount > maxBytes) {
        end('Gateway 连接发送队列已满');
        return false;
      }
      socket.send(text);
      return true;
    };

    function end(reason: string) {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      clearTimeout(handshake);
      clearInterval(heartbeat);
      pending.clear();
      stop = undefined;
      try {
        socket.close();
      } catch {
        // The connection is already unavailable.
      }
      if (!reason) return;
      report({ state: 'waiting', error: reason });
      const interval = Math.min(20_000, 500 * 2 ** Math.min(delay++, 6));
      retry = setTimeout(
        () => {
          retry = undefined;
          start();
        },
        interval * (0.6 + Math.random() * 0.4),
      );
    }

    function exchange(
      code: number,
      uri: string,
      receive: (frame: Wire) => void,
      kwargs?: object,
    ) {
      if (pending.size >= 24) return end('Gateway 请求队列已满');
      const id = ++request;
      const message: Wire = [code, id, {}, uri];
      if (kwargs) message.push([], kwargs);
      pending.set(id, receive);
      if (!send(message)) end('无法发送 Gateway 请求');
    }

    function gatewayCall(procedure: string) {
      return new Promise<unknown>((resolve, reject) => {
        if (lifetime.signal.aborted)
          return reject(new PrgError('prg.error.connection_lost'));
        const abort = () => reject(new PrgError('prg.error.connection_lost'));
        lifetime.signal.addEventListener('abort', abort, { once: true });
        exchange(48, procedure, (frame) => {
          lifetime.signal.removeEventListener('abort', abort);
          if (frame[0] === 50 && Array.isArray(frame[3])) resolve(frame[3][0]);
          else
            reject(
              new PrgError(
                typeof frame[4] === 'string'
                  ? frame[4]
                  : 'prg.error.connection_lost',
              ),
            );
        });
      });
    }

    const upstream: typeof fetch = async (url, options) => {
      const signal = options?.signal
        ? AbortSignal.any([options.signal, lifetime.signal])
        : lifetime.signal;
      for (;;) {
        signal.throwIfAborted();
        const slot = await gatewayCall('prg.system.api.reserve');
        if (
          !dict(slot) ||
          typeof slot.retry_ms !== 'number' ||
          slot.retry_ms < 0 ||
          slot.retry_ms > 1000
        )
          throw new PrgError('prg.error.connection_lost');
        if (slot.retry_ms === 0) break;
        await new Promise((resolve) =>
          setTimeout(resolve, slot.retry_ms as number),
        );
      }
      signal.throwIfAborted();
      const response = await fetch(url, { ...options, signal });
      if (response.status === 429 || response.status === 503)
        await gatewayCall('prg.system.api.pause').catch(() => {});
      return response;
    };
    const handlers = createHandlers(version, upstream, () =>
      gatewayCall('prg.system.api.pause').catch(() => {}),
    );

    function ready() {
      phase = 'ready';
      delay = 0;
      clearTimeout(handshake);
      report({ state: 'connected', error: '' });
    }

    function announce() {
      const prefix = 'prg.provider.' + cfg.providerId + '.';
      let index = 0;
      const desired = [...subscriptions];
      const subscribe = () => {
        const sub = desired.shift();
        if (!sub) return ready();
        exchange(32, sub[0], (frame) => {
          if (frame[0] !== 33 || !numberId(frame[2]))
            return end('Gateway 拒绝事件订阅');
          topics.set(frame[2], sub[1]);
          subscribe();
        });
      };
      const register = () => {
        const method = capabilities[index++];
        if (!method) {
          exchange(
            48,
            'prg.provider.register',
            (frame) => {
              if (frame[0] !== 50) return end('Gateway 拒绝 Provider 登记');
              subscribe();
            },
            {
              provider_id: cfg.providerId,
              instance_id: instance,
              provider_type: 'cloud115',
              display_name: '115 Cloud Drive',
              host_id: cfg.providerId.split('.').at(-1),
              version,
              protocol_version: protocolVersion,
              capabilities,
            },
          );
          return;
        }
        exchange(64, prefix + method, (frame) => {
          if (frame[0] !== 65 || !numberId(frame[2]))
            return end('Gateway 拒绝注册 Provider 方法');
          methods.set(frame[2], method);
          register();
        });
      };
      register();
    }

    async function process(frame: Wire) {
      const kind = frame[0];
      if (kind === 3) return end('Gateway 拒绝建立会话');
      if (kind === 6) {
        send([6, {}, 'wamp.close.goodbye_and_out']);
        return end('Gateway 已关闭会话');
      }
      if (phase === 'hello') {
        if (kind !== 2 || !numberId(frame[1]) || !dict(frame[2]))
          return end('Gateway 会话响应无效');
        phase = 'register';
        announce();
        return;
      }
      if (kind === 68 && numberId(frame[1]) && numberId(frame[2])) {
        const invocation = frame[1];
        const method = methods.get(frame[2]);
        const positional = frame[4] ?? [];
        const keyword = frame[5] ?? {};
        if (!method || !Array.isArray(positional) || !dict(keyword)) {
          send([8, 68, invocation, {}, 'wamp.error.invalid_argument']);
          return;
        }
        if (calls >= 8) {
          send([8, 68, invocation, {}, 'prg.error.resource_limit']);
          return;
        }
        calls++;
        try {
          const invocationSignal = AbortSignal.any([
            lifetime.signal,
            AbortSignal.timeout(method.startsWith('text.') ? 39_000 : 11_000),
          ]);
          const result = await handlers(
            method,
            positional,
            keyword,
            invocationSignal,
          );
          if (!send([70, invocation, {}, [result]]))
            send([8, 68, invocation, {}, 'prg.error.resource_limit']);
        } catch (error) {
          send([
            8,
            68,
            invocation,
            {},
            error instanceof PrgError
              ? error.uri
              : 'prg.error.provider_operation_failed',
          ]);
        } finally {
          calls--;
        }
        return;
      }
      if (kind === 36 && numberId(frame[1]) && Array.isArray(frame[4])) {
        topics.get(frame[1])?.(frame[4]);
        return;
      }
      const key = kind === 8 ? frame[2] : frame[1];
      if (numberId(key)) {
        const receive = pending.get(key);
        if (receive) {
          pending.delete(key);
          receive(frame);
        }
      }
    }

    stop = () => {
      if (phase === 'ready') send([6, {}, 'wamp.close.normal']);
      end('');
    };
    report({ state: 'connecting', error: '' });
    const handshake = setTimeout(() => end('Gateway 握手或注册超时'), 10_000);
    const heartbeat = setInterval(() => {
      if (phase !== 'ready') return;
      if (Date.now() - lastMessage >= 24_000) return end('Gateway 心跳超时');
      exchange(48, 'prg.system.ping', (frame) => {
        if (frame[0] !== 50) end('Gateway 拒绝心跳请求');
      });
    }, 8_000);
    socket.onopen = () => {
      if (socket.protocol !== protocol) return end('Gateway 未协商 WAMP JSON');
      send([
        1,
        'prg',
        {
          roles: { caller: {}, callee: {}, publisher: {}, subscriber: {} },
        },
      ]);
    };
    socket.onmessage = (event) => {
      if (lifetime.signal.aborted) return;
      if (
        typeof event.data !== 'string' ||
        encoder.encode(event.data).length > maxBytes
      )
        return end('Gateway 消息无效');
      lastMessage = Date.now();
      try {
        const frame: unknown = JSON.parse(event.data);
        if (!Array.isArray(frame)) return end('Gateway 消息无效');
        void process(frame).catch(() => end('无法处理 Gateway 响应'));
      } catch {
        end('Gateway 消息无效');
      }
    };
    socket.onerror = () => {
      error = '无法连接 Gateway，请检查 Gateway 是否已启动及地址是否正确';
    };
    socket.onclose = () => end(error);
  }

  return {
    configure(next: PrgConfig) {
      stop?.();
      clearTimeout(retry);
      retry = undefined;
      delay = 0;
      config = next;
      if (next.enabled) start();
      else report({ state: 'disabled', error: '' });
    },
    wake: start,
  };
}
