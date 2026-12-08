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
const maxBytes = 256 * 1024;
const encoder = new TextEncoder();

function dict(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function numberId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

async function sign(secret: string, challenge: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const data = await crypto.subtle.sign('HMAC', key, encoder.encode(challenge));
  return btoa(String.fromCharCode(...new Uint8Array(data)));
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
  const handlers = createHandlers(version);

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
      if (pending.size >= 8) return end('Gateway 请求队列已满');
      const id = ++request;
      const message: Wire = [code, id, {}, uri];
      if (kwargs) message.push([], kwargs);
      pending.set(id, receive);
      if (!send(message)) end('无法发送 Gateway 请求');
    }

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
              host_id: cfg.hostId,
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
      if (kind === 3) return end('Gateway 拒绝建立会话，请检查认证配置');
      if (kind === 6) {
        send([6, {}, 'wamp.close.goodbye_and_out']);
        return end('Gateway 已关闭会话');
      }
      if (phase === 'hello' && kind === 4) {
        const extra = frame[2];
        if (
          frame[1] !== 'wampcra' ||
          !dict(extra) ||
          typeof extra.challenge !== 'string' ||
          extra.challenge.length > 8192
        )
          return end('Gateway 认证挑战无效');
        const claims: unknown = JSON.parse(extra.challenge);
        if (
          !dict(claims) ||
          claims.authid !== cfg.authId ||
          claims.authmethod !== 'wampcra' ||
          !numberId(claims.session)
        )
          return end('Gateway 认证身份不匹配');
        phase = 'auth';
        send([5, await sign(cfg.secret, extra.challenge), {}]);
        return;
      }
      if (phase === 'auth' && kind === 2) {
        const details = frame[2];
        if (
          !dict(details) ||
          details.authid !== cfg.authId ||
          details.authmethod !== 'wampcra'
        )
          return end('Gateway 会话身份不匹配');
        phase = 'register';
        announce();
        return;
      }
      if (phase === 'hello' || phase === 'auth')
        return end('Gateway 会话响应无效');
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
          const result = await handlers(
            method,
            positional,
            keyword,
            lifetime.signal,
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
        cfg.realm,
        {
          roles: { caller: {}, callee: {}, publisher: {}, subscriber: {} },
          authid: cfg.authId,
          authmethods: ['wampcra'],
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
      error = '无法连接 Gateway，请检查地址和浏览器来源授权';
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
