import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Tool } from '../../domain/interfaces.js';
import { ProcessRunner } from './process-runner.js';
import { Workspace } from './workspace.js';

abstract class GitToolBase {
  constructor(protected readonly workspace: Workspace, protected readonly runner: ProcessRunner) {}
  protected async git(args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const result = await this.runner.run('git', args, { cwd: this.workspace.root, timeoutMs: 30_000 });
    if (result.exitCode !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`);
    return result;
  }

  protected async untrackedFiles(): Promise<string[]> {
    const result = await this.git(['ls-files', '--others', '--exclude-standard', '-z']);
    return result.stdout.split('\0').filter(Boolean).slice(0, 200);
  }

  protected async untrackedPatch(): Promise<string> {
    const patches: string[] = [];
    for (const relative of await this.untrackedFiles()) {
      const absolute = path.resolve(this.workspace.root, relative);
      const rel = path.relative(this.workspace.root, absolute);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const stat = await fs.lstat(absolute).catch(() => undefined);
      if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) continue;
      const result = await this.runner.run('git', ['diff', '--no-index', '--binary', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', relative], { cwd: this.workspace.root, timeoutMs: 30_000 });
      if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(result.stderr || `git diff --no-index failed for ${relative}`);
      if (result.stdout.trim()) patches.push(result.stdout.trimEnd());
    }
    return patches.join('\n');
  }
}

export class GitStatusTool extends GitToolBase implements Tool {
  readonly name = 'git_status';
  readonly description = 'Return concise Git workspace status.';
  async execute(): Promise<unknown> {
    const result = await this.git(['status', '--short', '--branch']);
    return { status: result.stdout };
  }
}

export class GitDiffTool extends GitToolBase implements Tool {
  readonly name = 'git_diff';
  readonly description = 'Return Git diff. With {base:"<commit>"}, includes committed and uncommitted changes since that base; otherwise returns working/staged diff.';
  async execute(raw: Record<string, unknown> = {}): Promise<unknown> {
    const args = z.object({ base: z.string().regex(/^[0-9a-fA-F]{7,40}$/).optional() }).parse(raw);
    if (args.base) {
      const diff = await this.git(['diff', '--no-ext-diff', args.base, '--']);
      const stat = await this.git(['diff', '--stat', args.base, '--']);
      const untracked = await this.untrackedFiles();
      const untrackedPatch = await this.untrackedPatch();
      return { base: args.base, diff: [diff.stdout.trimEnd(), untrackedPatch.trimEnd()].filter(Boolean).join('\n'), stat: stat.stdout, untracked };
    }
    const unstaged = await this.git(['diff', '--no-ext-diff', '--']);
    const staged = await this.git(['diff', '--cached', '--no-ext-diff', '--']);
    const untracked = await this.untrackedFiles();
    const untrackedPatch = await this.untrackedPatch();
    return { unstaged: unstaged.stdout, staged: staged.stdout, untracked, untrackedPatch };
  }
}
