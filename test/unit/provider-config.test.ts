import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderConfigSchema } from '../../src/domain/provider-config.js';

test('provider config accepts data-testid locator contracts', () => {
  const config = ProviderConfigSchema.parse({
    name: 'example',
    url: 'https://example.com/chat',
    profileDir: '.profile',
    composer: [{ kind: 'testId', value: 'chat-composer' }],
    send: [{ kind: 'testId', value: 'send-button', attribute: 'data-testid' }]
  });
  assert.equal(config.composer[0]?.kind, 'testId');
});

test('provider config supports custom data-* test-id attributes', () => {
  const config = ProviderConfigSchema.parse({
    name: 'example',
    url: 'https://example.com/chat',
    profileDir: '.profile',
    composer: [{ kind: 'testId', value: 'composer', attribute: 'data-qa' }]
  });
  assert.equal(config.composer[0]?.attribute, 'data-qa');
});

test('provider config rejects unsafe test-id attribute names', () => {
  assert.throws(() => ProviderConfigSchema.parse({
    name: 'example',
    url: 'https://example.com/chat',
    profileDir: '.profile',
    composer: [{ kind: 'testId', value: 'composer', attribute: 'onclick' }]
  }));
});

test('provider config accepts an existing Chrome CDP endpoint', () => {
  const config = ProviderConfigSchema.parse({
    name: 'cdp-chat',
    url: 'https://example.com/chat',
    profileDir: '.unused-when-cdp',
    cdpUrl: 'http://127.0.0.1:9222',
    composer: [{ kind: 'role', role: 'textbox' }]
  });
  assert.equal(config.cdpUrl, 'http://127.0.0.1:9222');
});
