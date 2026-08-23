import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProcessRunner } from '../tools/process-runner.js';

export interface WorktreeSession {
  id: string;
  originalWorkspace: string;
  repoRoot: string;
  worktreeRoot: string;
  workspaceRoot: string;
  branch: string;
  sourceCommit: string;
  baseCommit: string;
  baselineIncludedDirtyState: boolean;
}

export class GitWorktreeManager {
  constructor(private readonly runner = new ProcessRunner()) {}

  async create(originalWorkspace: string, requestedId?: string): Promise<WorktreeSession> {
    const original = path.resolve(originalWorkspace);
    const repo = await this.git(original, ['rev-parse', '--show-toplevel']);
    const repoRoot = path.resolve(repo.stdout.trim());
    const source = await this.git(repoRoot, ['rev-parse', 'HEAD']);
    const sourceCommit = source.stdout.trim();
    const relativeWorkspace = path.relative(repoRoot, original);
    if (relativeWorkspace.startsWith('..') || path.isAbsolute(relativeWorkspace)) throw new Error('Workspace must be inside its Git repository');

    // Capture the caller's current tracked + untracked state before creating the worktree.
    const dirtyPatchResult = await this.git(repoRoot, ['diff', '--binary', 'HEAD', '--']);
    const dirtyPatch = dirtyPatchResult.stdout;
    const untrackedResult = await this.git(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z']);
    const untracked = untrackedResult.stdout.split('\0').filter(Boolean);
    const hasDirtyState = Boolean(dirtyPatch.trim() || untracked.length > 0);

    const id = sanitizeId(requestedId ?? `${new Date().toISOString().replace(/[-:.TZ]/g, '')}-${process.pid}`);
    const branch = `agentbridge/${id}`;
    const parent = path.join(os.tmpdir(), 'reverse-agent-bridge-worktrees');
    await fs.mkdir(parent, { recursive: true });
    const worktreeRoot = path.join(parent, id);
    await fs.rm(worktreeRoot, { recursive: true, force: true });

    const add = await this.runner.run('git', ['worktree', 'add', '-b', branch, worktreeRoot, sourceCommit], { cwd: repoRoot, timeoutMs: 120_000 });
    if (add.exitCode !== 0) throw new Error(add.stderr || add.stdout || 'git worktree add failed');

    try {
      if (dirtyPatch.trim()) {
        const apply = await this.runner.run('git', ['apply', '--whitespace=nowarn', '-'], { cwd: worktreeRoot, timeoutMs: 60_000, input: dirtyPatch });
        if (apply.exitCode !== 0) throw new Error(`Unable to mirror dirty tracked state into worktree: ${apply.stderr || apply.stdout}`);
      }
      for (const relative of untracked) {
        if (!isSensitiveWorktreeRelative(relative)) await copyUntracked(repoRoot, worktreeRoot, relative);
      }
      await copySupportFile(repoRoot, worktreeRoot, 'local.properties');
      await copySupportFile(repoRoot, worktreeRoot, 'android/local.properties');

      let baseCommit = sourceCommit;
      const status = await this.git(worktreeRoot, ['status', '--porcelain']);
      if (status.stdout.trim()) {
        await this.git(worktreeRoot, ['add', '-A']);
        await this.git(worktreeRoot, [
          '-c', 'user.name=AgentBridge', '-c', 'user.email=agentbridge@localhost',
          'commit', '--no-verify', '-m', 'agentbridge: captured workspace baseline'
        ]);
        baseCommit = (await this.git(worktreeRoot, ['rev-parse', 'HEAD'])).stdout.trim();
      }

      const workspaceRoot = relativeWorkspace && relativeWorkspace !== '.' ? path.join(worktreeRoot, relativeWorkspace) : worktreeRoot;
      return { id, originalWorkspace: original, repoRoot, worktreeRoot, workspaceRoot, branch, sourceCommit, baseCommit, baselineIncludedDirtyState: hasDirtyState };
    } catch (error) {
      await this.runner.run('git', ['worktree', 'remove', '--force', worktreeRoot], { cwd: repoRoot, timeoutMs: 120_000 }).catch(() => undefined);
      await this.runner.run('git', ['branch', '-D', branch], { cwd: repoRoot, timeoutMs: 30_000 }).catch(() => undefined);
      throw error;
    }
  }

  async diff(session: WorktreeSession): Promise<{ patch: string; stat: string; status: string }> {
    const diff = await this.git(session.worktreeRoot, ['diff', '--binary', '--no-ext-diff', session.baseCommit, '--']);
    const stat = await this.git(session.worktreeRoot, ['diff', '--stat', session.baseCommit, '--']);
    const untrackedPatch = await this.untrackedPatch(session.worktreeRoot);
    const status = await this.git(session.worktreeRoot, ['status', '--short']);
    const patch = [diff.stdout.trimEnd(), untrackedPatch.trimEnd()].filter(Boolean).join('\n');
    const untrackedCount = untrackedPatch ? (await this.untrackedFiles(session.worktreeRoot)).length : 0;
    const statText = [stat.stdout.trimEnd(), untrackedCount ? `${untrackedCount} untracked file(s) included in patch` : ''].filter(Boolean).join('\n');
    return { patch: patch ? `${patch}\n` : '', stat: statText ? `${statText}\n` : '', status: status.stdout };
  }

  private async untrackedFiles(cwd: string): Promise<string[]> {
    const result = await this.git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
    return result.stdout.split('\0').filter(Boolean).slice(0, 200);
  }

  private async untrackedPatch(cwd: string): Promise<string> {
    const files = await this.untrackedFiles(cwd);
    const patches: string[] = [];
    for (const relative of files) {
      const absolute = path.resolve(cwd, relative);
      if (!isContained(cwd, absolute)) continue;
      const stat = await fs.lstat(absolute).catch(() => undefined);
      if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) continue;
      const result = await this.runner.run('git', ['diff', '--no-index', '--binary', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', relative], { cwd, timeoutMs: 30_000 });
      if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(result.stderr || `git diff --no-index failed for ${relative}`);
      if (result.stdout.trim()) patches.push(result.stdout.trimEnd());
    }
    return patches.join('\n');
  }

  async cleanup(session: WorktreeSession): Promise<void> {
    const remove = await this.runner.run('git', ['worktree', 'remove', '--force', session.worktreeRoot], { cwd: session.repoRoot, timeoutMs: 120_000 });
    if (remove.exitCode !== 0) throw new Error(remove.stderr || remove.stdout || 'git worktree remove failed');
    const branch = await this.runner.run('git', ['branch', '-D', session.branch], { cwd: session.repoRoot, timeoutMs: 30_000 });
    if (branch.exitCode !== 0 && !/not found/i.test(branch.stderr)) throw new Error(branch.stderr || branch.stdout || 'git branch cleanup failed');
  }

  private async git(cwd: string, args: string[]) {
    const result = await this.runner.run('git', args, { cwd, timeoutMs: 30_000 });
    if (result.exitCode !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`);
    return result;
  }
}

async function copyUntracked(repoRoot: string, worktreeRoot: string, relative: string): Promise<void> {
  const source = path.resolve(repoRoot, relative);
  const target = path.resolve(worktreeRoot, relative);
  if (!isContained(repoRoot, source) || !isContained(worktreeRoot, target)) throw new Error(`Unsafe untracked path: ${relative}`);
  const stat = await fs.lstat(source);
  if (stat.isSymbolicLink()) return; // Never mirror untrusted symlinks across worktree boundary.
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (stat.isDirectory()) await fs.cp(source, target, { recursive: true, dereference: false });
  else if (stat.isFile()) await fs.copyFile(source, target);
}

async function copySupportFile(repoRoot: string, worktreeRoot: string, relative: string): Promise<void> {
  const source = path.join(repoRoot, relative);
  const exists = await fs.stat(source).then((stat) => stat.isFile()).catch(() => false);
  if (!exists) return;
  const target = path.join(worktreeRoot, relative);
  const targetExists = await fs.access(target).then(() => true).catch(() => false);
  if (targetExists) return;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);
}

function isSensitiveWorktreeRelative(relative: string): boolean {
  const normalized = relative.replaceAll('\\', '/').toLowerCase();
  const parts = normalized.split('/').filter(Boolean);
  if (parts.some((part) => ['.git', '.agentbridge', '.browser-profiles', '.ssh', '.gnupg', '.aws', '.azure', '.kube'].includes(part))) return true;
  const base = parts.at(-1) ?? '';
  if (base === '.env' || base.startsWith('.env.') || ['.npmrc', '.pypirc', 'credentials.json', 'service-account.json', 'id_rsa', 'id_ed25519'].includes(base)) return true;
  return /\.(pem|key|p12|pfx|jks|keystore)$/.test(base);
}

function isContained(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function sanitizeId(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  if (!cleaned) throw new Error('Invalid worktree task id');
  return cleaned;
}
