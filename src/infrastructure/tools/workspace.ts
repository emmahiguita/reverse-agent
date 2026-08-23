import path from 'node:path';
import fs from 'node:fs/promises';

const SENSITIVE_BASENAMES = new Set([
  '.env', '.env.local', '.env.production', '.npmrc', '.pypirc', 'local.properties',
  'credentials.json', 'service-account.json', 'id_rsa', 'id_ed25519'
]);
const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore']);
const SENSITIVE_DIRECTORIES = new Set([
  '.git', '.agentbridge', '.browser-profiles', '.ssh', '.gnupg', '.aws', '.azure', '.kube'
]);

export class Workspace {
  readonly root: string;
  private rootReal: string | undefined;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  resolve(relativePath = '.'): string {
    if (path.isAbsolute(relativePath)) throw new Error('Absolute paths are not allowed');
    const target = path.resolve(this.root, relativePath);
    const rel = path.relative(this.root, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Path escapes workspace');
    this.assertNotSensitive(target);
    return target;
  }

  async resolveExisting(relativePath = '.'): Promise<string> {
    const target = this.resolve(relativePath);
    const real = await fs.realpath(target);
    await this.assertRealContained(real);
    return target;
  }

  async resolveForWrite(relativePath: string): Promise<string> {
    const target = this.resolve(relativePath);
    try {
      const realTarget = await fs.realpath(target);
      await this.assertRealContained(realTarget);
      return target;
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }

    const existingAncestor = await this.findNearestExisting(path.dirname(target));
    const realAncestor = await fs.realpath(existingAncestor);
    await this.assertRealContained(realAncestor);
    return target;
  }

  relative(absolutePath: string): string {
    return path.relative(this.root, absolutePath).replaceAll(path.sep, '/');
  }

  isSensitiveRelative(relativePath: string): boolean {
    try {
      this.assertNotSensitive(path.resolve(this.root, relativePath));
      return false;
    } catch {
      return true;
    }
  }

  async ensureExists(): Promise<void> {
    const stat = await fs.stat(this.root);
    if (!stat.isDirectory()) throw new Error(`Workspace is not a directory: ${this.root}`);
    this.rootReal = await fs.realpath(this.root);
  }

  private async assertRealContained(realTarget: string): Promise<void> {
    const rootReal = this.rootReal ?? await fs.realpath(this.root);
    this.rootReal = rootReal;
    const rel = path.relative(rootReal, realTarget);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Resolved path escapes workspace through a symlink');
    }
  }

  private async findNearestExisting(start: string): Promise<string> {
    let current = start;
    while (true) {
      try {
        await fs.access(current);
        return current;
      } catch (error) {
        if (!isNotFound(error)) throw error;
        const parent = path.dirname(current);
        if (parent === current) throw new Error('No existing parent found for write target');
        current = parent;
      }
    }
  }

  private assertNotSensitive(target: string): void {
    const rel = path.relative(this.root, target);
    const parts = rel.split(path.sep).filter(Boolean).map((part) => part.toLowerCase());
    const sensitiveDir = parts.find((part) => SENSITIVE_DIRECTORIES.has(part));
    if (sensitiveDir) throw new Error(`Sensitive directory is blocked: ${sensitiveDir}`);

    const base = path.basename(target).toLowerCase();
    const ext = path.extname(base).toLowerCase();
    if (SENSITIVE_BASENAMES.has(base) || SENSITIVE_EXTENSIONS.has(ext)) {
      throw new Error(`Sensitive file is blocked: ${base}`);
    }
    if (base.startsWith('.env.')) throw new Error(`Sensitive file is blocked: ${base}`);
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT';
}
