import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuditLogger } from '../../domain/interfaces.js';
import { redactValue } from '../security/redaction.js';

export class JsonlAuditLogger implements AuditLogger {
  constructor(private readonly file: string) {}
  async write(event: Record<string, unknown>): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const payload = JSON.stringify({ ts: new Date().toISOString(), ...(redactValue(event) as Record<string, unknown>) });
    await fs.appendFile(this.file, `${payload}\n`, { encoding: 'utf8', mode: 0o600 });
    await fs.chmod(this.file, 0o600).catch(() => undefined);
  }
}

export class NullAuditLogger implements AuditLogger {
  async write(): Promise<void> {}
}
