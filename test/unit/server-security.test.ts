import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../../src/infrastructure/server/create-server.js';
import type { ToolExecutor } from '../../src/domain/interfaces.js';

const executor: ToolExecutor = {
  catalog: () => [{ name: 'read_file', description: 'read' }],
  execute: async (call) => ({
    protocol: 'reverse-agent/1.0',
    type: 'tool_result',
    id: call.id,
    tool: call.tool,
    status: 'success',
    result: { ok: true }
  })
};

test('local API protects v1 endpoints with bearer token', async () => {
  const token = '12345678901234567890123456789012';
  const app = createServer({ executor, workspaceRoot: '/tmp/workspace', apiToken: token });
  try {
    const denied = await app.inject({ method: 'GET', url: '/v1/tools', headers: { host: '127.0.0.1:7432' } });
    assert.equal(denied.statusCode, 401);

    const allowed = await app.inject({
      method: 'GET',
      url: '/v1/tools',
      headers: { host: '127.0.0.1:7432', authorization: `Bearer ${token}` }
    });
    assert.equal(allowed.statusCode, 200);
  } finally {
    await app.close();
  }
});

test('local API rejects DNS-rebinding style Host and remote Origin headers', async () => {
  const token = '12345678901234567890123456789012';
  const app = createServer({ executor, workspaceRoot: '/tmp/workspace', apiToken: token });
  try {
    const badHost = await app.inject({ method: 'GET', url: '/health', headers: { host: 'attacker.example' } });
    assert.equal(badHost.statusCode, 403);

    const badOrigin = await app.inject({
      method: 'GET',
      url: '/v1/tools',
      headers: {
        host: '127.0.0.1:7432',
        origin: 'https://attacker.example',
        authorization: `Bearer ${token}`
      }
    });
    assert.equal(badOrigin.statusCode, 403);
  } finally {
    await app.close();
  }
});
