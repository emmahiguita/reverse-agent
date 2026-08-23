import test from 'node:test';
import assert from 'node:assert/strict';
import { TabMatchSchema } from '../../src/domain/provider-config.js';

test('tab match schema validates url and title patterns', () => {
  const tab = TabMatchSchema.parse({
    urlPattern: '^https://chat\\.deepseek\\.com',
    titlePattern: 'DeepSeek',
    openIfMissing: true
  });

  assert.equal(tab.openIfMissing, true);
  assert.match('https://chat.deepseek.com/c/1234', new RegExp(tab.urlPattern!, 'i'));
  assert.doesNotMatch('https://google.com', new RegExp(tab.urlPattern!, 'i'));
});

test('tab match schema has default openIfMissing=true', () => {
  const tab = TabMatchSchema.parse({});
  assert.equal(tab.openIfMissing, true);
});
