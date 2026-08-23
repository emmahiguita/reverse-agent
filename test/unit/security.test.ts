import test from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets, redactValue } from '../../src/infrastructure/security/redaction.js';
import { sanitizeEnvironment } from '../../src/infrastructure/tools/process-runner.js';

test('redacts common secrets before SaaS/audit output', () => {
  const text = [
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
    'token=ghp_abcdefghijklmnopqrstuvwxyz1234567890',
    'api_key=sk-abcdefghijklmnopqrstuvwxyz1234567890',
    'password=supersecret123'
  ].join('\n');
  const redacted = redactSecrets(text);
  assert.doesNotMatch(redacted, /supersecret123/);
  assert.doesNotMatch(redacted, /ghp_abcdefghijklmnopqrstuvwxyz/);
  assert.doesNotMatch(redacted, /sk-abcdefghijklmnopqrstuvwxyz/);
  assert.match(redacted, /REDACTED/);
});

test('redacts sensitive object keys recursively', () => {
  const output = redactValue({ nested: { apiToken: 'abc', ok: 'visible' }, cookie: 'session=123' }) as Record<string, unknown>;
  assert.deepEqual(output, { nested: { apiToken: '<REDACTED>', ok: 'visible' }, cookie: '<REDACTED>' });
});

test('process environment strips secret-like variable names', () => {
  const env = sanitizeEnvironment({
    PATH: '/bin',
    JAVA_HOME: '/jdk',
    OPENAI_API_KEY: 'secret',
    GITHUB_TOKEN: 'secret',
    DB_PASSWORD: 'secret'
  });
  assert.equal(env.PATH, '/bin');
  assert.equal(env.JAVA_HOME, '/jdk');
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.DB_PASSWORD, undefined);
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
});
