import test from 'node:test';
import assert from 'node:assert/strict';
import type { BrowserSession } from '../../src/domain/browser.js';
import type { BrowserConnectionConfig } from '../../src/domain/browser-config.js';
import { BrowserPool } from '../../src/infrastructure/browser/browser-pool.js';
import { BrowserManager } from '../../src/infrastructure/browser/browser-manager.js';

class MockBrowserSession implements BrowserSession {
  closed = false;
  failUrl = false;
  constructor(readonly connectionId: string) {}
  async currentUrl(): Promise<string> {
    if (this.failUrl) throw new Error('Session disconnected');
    return 'http://example.com';
  }
  async goto(): Promise<void> {}
  async selectTab(): Promise<void> {}
  async firstVisible(): Promise<null> { return null; }
  async count(): Promise<number> { return 0; }
  async lastText(): Promise<string> { return ''; }
  async bodyText(): Promise<string> { return ''; }
  async anyVisible(): Promise<boolean> { return false; }
  async discoverTestingAttributes(): Promise<[]> { return []; }
  async close(): Promise<void> { this.closed = true; }
}

test('browser pool acquires, tracks status, releases and reuses sessions', async () => {
  let createdCount = 0;
  const mockManager = {
    async connect(config: BrowserConnectionConfig) {
      createdCount += 1;
      return new MockBrowserSession(config.id);
    }
  } as unknown as BrowserManager;

  const pool = new BrowserPool(mockManager);
  const config: BrowserConnectionConfig = {
    id: 'test-chrome',
    kind: 'playwright-managed',
    channel: 'chromium',
    userDataDir: '.test-profile',
    headless: true,
    keepAlive: true,
    allowedOrigins: [],
    allowRemoteEndpoint: false
  };

  const session1 = await pool.acquire(config);
  assert.equal(pool.getStatus('test-chrome'), 'busy');
  assert.equal(createdCount, 1);

  pool.release('test-chrome');
  assert.equal(pool.getStatus('test-chrome'), 'healthy');

  const session2 = await pool.acquire(config);
  assert.equal(session1, session2);
  assert.equal(createdCount, 1);

  pool.release('test-chrome');
  await pool.closeAll();
  assert.equal(pool.getStatus('test-chrome'), undefined);
});

test('browser pool auto-recovers with retry once on dead connection', async () => {
  let createdCount = 0;
  let activeSession: MockBrowserSession | null = null;

  const mockManager = {
    async connect(config: BrowserConnectionConfig) {
      createdCount += 1;
      activeSession = new MockBrowserSession(`${config.id}-${createdCount}`);
      return activeSession;
    }
  } as unknown as BrowserManager;

  const pool = new BrowserPool(mockManager);
  const config: BrowserConnectionConfig = {
    id: 'test-retry',
    kind: 'playwright-managed',
    channel: 'chromium',
    userDataDir: '.test-profile-2',
    headless: true,
    keepAlive: true,
    allowedOrigins: [],
    allowRemoteEndpoint: false
  };

  let executionAttempts = 0;
  const result = await pool.withSession(config, async (session) => {
    executionAttempts += 1;
    if (executionAttempts === 1) {
      throw new Error('CDP connection severed');
    }
    return `success-${session.connectionId}`;
  });

  assert.equal(executionAttempts, 2);
  assert.equal(createdCount, 2);
  assert.match(result, /^success-test-retry-2$/);
});
