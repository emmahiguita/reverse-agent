import test from 'node:test';
import assert from 'node:assert/strict';
import { loadProviderAndBrowser } from '../../src/cli.js';

test('loadProviderAndBrowser resolves browserRef correctly for chatgpt', async () => {
  const { providerConfig, browserConfig } = await loadProviderAndBrowser('config/providers/chatgpt.json');
  assert.equal(providerConfig.name, 'chatgpt');
  assert.equal(browserConfig.id, 'chrome-ai');
  assert.equal(browserConfig.kind, 'playwright-managed');
});

test('loadProviderAndBrowser resolves corrected chatgpt-active to chrome-cdp', async () => {
  const { providerConfig, browserConfig } = await loadProviderAndBrowser('config/providers/chatgpt-active.json');
  assert.equal(providerConfig.name, 'chatgpt-active-session');
  assert.equal(browserConfig.id, 'chrome-cdp');
  assert.equal(browserConfig.kind, 'playwright-cdp');
});

test('loadProviderAndBrowser resolves mock-chat to mock-browser', async () => {
  const { providerConfig, browserConfig } = await loadProviderAndBrowser('config/providers/mock-chat.json');
  assert.equal(providerConfig.name, 'mock-chat');
  assert.equal(browserConfig.id, 'mock-browser');
  assert.equal(browserConfig.kind, 'playwright-managed');
});
