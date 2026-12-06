import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { ExtensionRunner } from 'wxt';

export function cloud115Runner(
  executable: string,
  profile: string,
  extension: string,
  port: number,
  appMode: boolean,
): ExtensionRunner {
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Invalid Cloud115 CDP port.');
  const endpoint = 'http://127.0.0.1:' + port;
  let child: ChildProcess | undefined;

  async function debuggerUrl() {
    const response = await fetch(endpoint + '/json/version', {
      signal: AbortSignal.timeout(1000),
    });
    const body = (await response.json()) as { webSocketDebuggerUrl?: string };
    return body.webSocketDebuggerUrl;
  }

  return {
    async openBrowser() {
      if (child && child.exitCode === null && !child.killed) return;
      if (await debuggerUrl().catch(() => undefined))
        throw new Error('Cloud115 CDP port is already in use.');
      await mkdir(profile, { recursive: true });
      const url = 'https://115.com/storage/allfiles';
      child = spawn(
        executable,
        [
          '--user-data-dir=' + resolve(profile),
          '--load-extension=' + resolve(extension),
          '--remote-debugging-address=127.0.0.1',
          '--remote-debugging-port=' + port,
          '--no-first-run',
          '--no-default-browser-check',
          appMode ? '--app=' + url : url,
        ],
        { stdio: 'ignore', windowsHide: false },
      );
      await once(child, 'spawn');
      for (let attempt = 0; attempt < 24; attempt++) {
        if (await debuggerUrl().catch(() => undefined)) return;
        if (child.exitCode !== null) break;
        await setTimeout(250);
      }
      await this.closeBrowser?.();
      throw new Error(
        '115 did not expose local CDP. Check the chosen profile and browser executable.',
      );
    },
    async closeBrowser() {
      const running = child;
      child = undefined;
      if (!running || running.exitCode !== null || running.killed) return;
      try {
        const address = await debuggerUrl();
        if (address) {
          const socket = new WebSocket(address);
          try {
            await Promise.race([
              once(socket, 'open'),
              setTimeout(1500).then(() => {
                throw new Error('CDP timeout');
              }),
            ]);
            socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
            await Promise.race([once(running, 'exit'), setTimeout(3500)]);
          } finally {
            socket.close();
          }
        }
      } catch {
        // The browser may have closed before CDP could attach.
      }
      if (running.exitCode === null) running.kill();
    },
  };
}
