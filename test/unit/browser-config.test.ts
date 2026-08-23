import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserConnectionConfigSchema } from '../../src/domain/browser-config.js';

test('validates playwright-managed browser config', () => {
  const config = BrowserConnectionConfigSchema.parse({
    id: 'chrome-managed',
    kind: 'playwright-managed',
    channel: 'chrome',
    userDataDir: '.profiles/chrome',
    headless: true
  });
  assert.equal(config.kind, 'playwright-managed');
  assert.equal(config.headless, true);
});

test('validates playwright-cdp loopback enforcement', () => {
  // Local loopback is allowed
  const local = BrowserConnectionConfigSchema.parse({
    id: 'cdp-local',
    kind: 'playwright-cdp',
    cdpUrl: 'http://127.0.0.1:9222'
  });
  assert.equal(local.id, 'cdp-local');

  // Remote without allowRemoteEndpoint is rejected
  assert.throws(() => BrowserConnectionConfigSchema.parse({
    id: 'cdp-remote',
    kind: 'playwright-cdp',
    cdpUrl: 'http://remote-machine.example:9222'
  }), /Remote CDP endpoints require allowRemoteEndpoint=true/);

  // Remote with allowRemoteEndpoint=true is allowed
  const remoteAllowed = BrowserConnectionConfigSchema.parse({
    id: 'cdp-remote-ok',
    kind: 'playwright-cdp',
    cdpUrl: 'http://remote-machine.example:9222',
    allowRemoteEndpoint: true
  });
  assert.equal(remoteAllowed.allowRemoteEndpoint, true);
});

test('validates selenium-managed and selenium-cdp config', () => {
  const seleniumManaged = BrowserConnectionConfigSchema.parse({
    id: 'selenium-chrome',
    kind: 'selenium-managed',
    browser: 'chrome',
    userDataDir: '.profiles/selenium'
  });
  assert.equal(seleniumManaged.kind, 'selenium-managed');

  const seleniumCdp = BrowserConnectionConfigSchema.parse({
    id: 'selenium-cdp-test',
    kind: 'selenium-cdp',
    browser: 'chrome',
    debuggerAddress: '127.0.0.1:9222'
  });
  assert.equal(seleniumCdp.kind, 'selenium-cdp');

  // Remote selenium-cdp rejected without allowRemoteEndpoint
  assert.throws(() => BrowserConnectionConfigSchema.parse({
    id: 'selenium-cdp-remote',
    kind: 'selenium-cdp',
    browser: 'chrome',
    debuggerAddress: '192.168.1.50:9222'
  }), /Remote CDP endpoints require allowRemoteEndpoint=true/);
});
