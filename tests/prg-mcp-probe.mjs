import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

export async function startMcpProbe(program, env) {
  const child = spawn(program, [], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  await once(child, 'spawn');
  const reader = createInterface({ input: child.stdout });
  const lines = reader[Symbol.asyncIterator]();
  let next = 0;

  async function read() {
    let timer;
    try {
      const line = await Promise.race([
        lines.next(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('MCP stdout timeout')),
            32_000,
          );
        }),
      ]);
      assert.equal(line.done, false);
      const frame = JSON.parse(line.value);
      assert.equal(frame.jsonrpc, '2.0');
      return frame;
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(method, params) {
    const id = ++next;
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n',
    );
    for (;;) {
      const frame = await read();
      if (frame.id === id) return frame;
      assert.equal(typeof frame.method, 'string');
    }
  }

  async function close() {
    reader.close();
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 3000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    const init = await request('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'prg-stdio-acceptance', version: '1' },
    });
    assert.equal(init.result?.serverInfo?.name, 'prg-mcp');
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) +
        '\n',
    );
    const result = (await request('tools/list', {})).result;
    assert.deepEqual(result?.tools.map((tool) => tool.name).sort(), [
      'get_gateway_status',
      'get_provider_status',
      'list_directory',
      'list_providers',
    ]);
    assert.ok(
      result.tools.every((tool) => tool.annotations.readOnlyHint === true),
    );
    return {
      close,
      async call(name, args = {}) {
        const result = await request('tools/call', { name, arguments: args });
        if (result.error) return { error: result.error.data?.code };
        assert.ok(
          result.result?.structuredContent,
          'expected structured MCP result',
        );
        return result.result.structuredContent;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
