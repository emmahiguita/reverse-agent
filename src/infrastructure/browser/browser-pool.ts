import type { BrowserConnectionConfig } from '../../domain/browser-config.js';
import type { BrowserSession } from '../../domain/browser.js';
import { BrowserManager } from './browser-manager.js';

export type SessionHealthStatus = 'connecting' | 'healthy' | 'busy' | 'degraded' | 'disconnected';

export interface PoolEntry {
  config: BrowserConnectionConfig;
  session: BrowserSession;
  status: SessionHealthStatus;
  lastUsed: number;
  inUseCount: number;
}

export class BrowserPool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly manager: BrowserManager;

  constructor(manager?: BrowserManager) {
    this.manager = manager ?? new BrowserManager();
  }

  async acquire(config: BrowserConnectionConfig): Promise<BrowserSession> {
    const existing = this.entries.get(config.id);
    if (existing && existing.status !== 'disconnected') {
      try {
        await existing.session.currentUrl();
        existing.status = 'busy';
        existing.inUseCount += 1;
        existing.lastUsed = Date.now();
        return existing.session;
      } catch {
        existing.status = 'degraded';
        await existing.session.close().catch(() => undefined);
        this.entries.delete(config.id);
      }
    }

    const session = await this.manager.connect(config);
    const entry: PoolEntry = {
      config,
      session,
      status: 'busy',
      lastUsed: Date.now(),
      inUseCount: 1
    };
    this.entries.set(config.id, entry);
    return session;
  }

  release(configId: string): void {
    const entry = this.entries.get(configId);
    if (!entry) return;
    entry.inUseCount = Math.max(0, entry.inUseCount - 1);
    if (entry.inUseCount === 0 && entry.status === 'busy') {
      entry.status = 'healthy';
    }
  }

  getStatus(configId: string): SessionHealthStatus | undefined {
    return this.entries.get(configId)?.status;
  }

  async withSession<T>(config: BrowserConnectionConfig, fn: (session: BrowserSession) => Promise<T>): Promise<T> {
    let session = await this.acquire(config);
    let retried = false;
    try {
      return await fn(session);
    } catch (error) {
      const entry = this.entries.get(config.id);
      if (entry) {
        entry.status = 'degraded';
        await entry.session.close().catch(() => undefined);
        this.entries.delete(config.id);
      }
      if (!retried) {
        retried = true;
        session = await this.acquire(config);
        return await fn(session);
      }
      throw error;
    } finally {
      this.release(config.id);
    }
  }

  async closeAll(): Promise<void> {
    for (const [id, entry] of this.entries) {
      entry.status = 'disconnected';
      await entry.session.close().catch(() => undefined);
      this.entries.delete(id);
    }
  }
}
