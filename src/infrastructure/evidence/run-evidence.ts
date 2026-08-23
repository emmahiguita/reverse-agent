import fs from 'node:fs/promises';
import path from 'node:path';

export class RunEvidenceStore {
  readonly runId: string;
  readonly directory: string;

  constructor(workspaceRoot: string, runId?: string) {
    this.runId = runId ?? `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
    this.directory = path.join(workspaceRoot, '.agentbridge', 'runs', this.runId);
  }

  async initialize(metadata: Record<string, unknown>): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
    await this.writeJson('run.json', { runId: this.runId, startedAt: new Date().toISOString(), ...metadata });
  }

  async writeJson(name: string, value: unknown): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
    await fs.writeFile(path.join(this.directory, safeName(name)), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  }

  async writeText(name: string, value: string): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
    await fs.writeFile(path.join(this.directory, safeName(name)), value, 'utf8');
  }
}

function safeName(name: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new Error('Invalid evidence file name');
  return name;
}
