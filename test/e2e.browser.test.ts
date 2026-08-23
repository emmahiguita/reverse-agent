import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ProviderConfigSchema } from '../src/domain/provider-config.js';
import { BrowserConnectionConfigSchema } from '../src/domain/browser-config.js';
import { createAgentLoopFromRuntime, createRuntime } from '../src/application/runtime.js';
import { BrowserChatProvider } from '../src/infrastructure/browser/chat-site-provider.js';

test('browser -> model tool request -> local tool -> model final', { timeout: 30_000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-e2e-'));
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }, null, 2));
  const mock = spawn(process.execPath, ['scripts/mock-chat.mjs'], { cwd: process.cwd(), stdio: 'ignore' });
  await new Promise((resolve) => setTimeout(resolve, 500));

  const browserConfig = BrowserConnectionConfigSchema.parse({
    id: 'mock-e2e',
    kind: 'playwright-managed',
    channel: 'chromium',
    userDataDir: path.join(root, '.profile'),
    headless: true,
    keepAlive: false,
    allowedOrigins: ['http://127.0.0.1:8799']
  });

  const providerConfig = ProviderConfigSchema.parse({
    name: 'mock',
    url: 'http://127.0.0.1:8799',
    tab: { urlPattern: '^http://127\\.0\\.0\\.1:8799', openIfMissing: true },
    composer: [{ kind: 'testId', value: 'chat-composer' }],
    send: [{ kind: 'testId', value: 'send-button' }],
    assistantMessages: [{ kind: 'testId', value: 'assistant-message' }],
    generationIndicators: [{ kind: 'testId', value: 'generation-indicator' }],
    timeouts: { navigationMs: 5000, responseMs: 5000, stableMs: 100 }
  });

  const provider = new BrowserChatProvider(providerConfig, browserConfig);
  try {
    const runtime = await createRuntime({ workspaceRoot: root });
    const result = await createAgentLoopFromRuntime(provider, runtime, 5).run('Verify the bridge.');
    assert.match(result.finalText, /end-to-end bridge verified/i);
  } finally {
    await provider.close();
    mock.kill('SIGTERM');
  }
});
