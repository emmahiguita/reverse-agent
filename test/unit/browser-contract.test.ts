import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PlaywrightBrowserDriver } from '../../src/infrastructure/browser/playwright/driver.js';
import type { BrowserConnectionConfig } from '../../src/domain/browser-config.js';

const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Contract Test Page</title></head>
<body>
  <h1>Contract Page Title</h1>
  <div data-testid="msg" class="text-cls">Message One</div>
  <div data-testid="msg" class="text-cls">Message Two</div>
  <input type="text" placeholder="Enter query here" data-qa="custom-input" />
  <button data-testid="action-btn" aria-label="Submit Form">Submit</button>
</body>
</html>`;

test('playwright session satisfies BrowserSession contract', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(8912, '127.0.0.1', () => resolve()));

  const tmpProfile = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-contract-pw-'));
  const config: BrowserConnectionConfig = {
    id: 'contract-test',
    kind: 'playwright-managed',
    channel: 'chromium',
    userDataDir: tmpProfile,
    headless: true,
    keepAlive: false,
    allowedOrigins: ['http://127.0.0.1:8912'],
    allowRemoteEndpoint: false
  };

  const driver = new PlaywrightBrowserDriver();
  const session = await driver.connect(config);
  try {
    await session.goto('http://127.0.0.1:8912');
    const url = await session.currentUrl();
    assert.match(url, /127\.0\.0\.1:8912/);

    // Count
    const msgCount = await session.count([{ kind: 'testId', value: 'msg' }]);
    assert.equal(msgCount, 2);

    // Last text
    const lastMsg = await session.lastText([{ kind: 'testId', value: 'msg' }]);
    assert.equal(lastMsg, 'Message Two');

    // firstVisible & fill
    const input = await session.firstVisible([{ kind: 'testId', value: 'custom-input', attribute: 'data-qa' }]);
    assert.ok(input);
    await input.fill('typed value');

    // anyVisible
    const visible = await session.anyVisible([{ kind: 'testId', value: 'action-btn' }]);
    assert.equal(visible, true);

    const missing = await session.anyVisible([{ kind: 'testId', value: 'non-existent' }], 50);
    assert.equal(missing, false);

    // Body text
    const body = await session.bodyText();
    assert.match(body, /Contract Page Title/);

    // discoverTestingAttributes
    const attrs = await session.discoverTestingAttributes();
    assert.ok(attrs.length >= 2);
    assert.ok(attrs.some((a) => a.value === 'msg'));
    assert.ok(attrs.some((a) => a.attribute === 'data-qa' && a.value === 'custom-input'));
  } finally {
    await session.close();
    server.close();
  }
});
