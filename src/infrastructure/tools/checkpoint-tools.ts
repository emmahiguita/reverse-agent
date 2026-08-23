import { z } from 'zod';
import type { Tool } from '../../domain/interfaces.js';
import { ProcessRunner } from './process-runner.js';
import { Workspace } from './workspace.js';

abstract class CheckpointBase {
  constructor(protected readonly workspace: Workspace, protected readonly runner: ProcessRunner) {}
  protected async git(args: string[], timeoutMs = 30_000) {
    const result = await this.runner.run('git', args, { cwd: this.workspace.root, timeoutMs });
    if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout || `git ${args.join(' ')} failed`);
    return result;
  }
}

export class GitCheckpointTool extends CheckpointBase implements Tool {
  readonly name = 'git_checkpoint';
  readonly description = 'Create a local checkpoint commit in the isolated AgentBridge worktree. Never exposed in a non-isolated workspace. args: {label?}';
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ label: z.string().max(120).default('checkpoint') }).parse(raw);
    const status = await this.git(['status', '--porcelain']);
    if (!status.stdout.trim()) {
      const head = await this.git(['rev-parse', 'HEAD']);
      return { created: false, commit: head.stdout.trim(), reason: 'working tree already clean' };
    }
    await this.git(['add', '-A', '--', '.', ':(exclude).agentbridge/**', ':(exclude).browser-profiles/**']);
    const commit = await this.git([
      '-c', 'user.name=AgentBridge', '-c', 'user.email=agentbridge@localhost',
      'commit', '--no-verify', '-m', `agentbridge: ${args.label}`
    ], 60_000);
    const head = await this.git(['rev-parse', 'HEAD']);
    return { created: true, commit: head.stdout.trim(), output: commit.stdout };
  }
}

export class GitRestoreCheckpointTool extends CheckpointBase implements Tool {
  readonly name = 'git_restore_checkpoint';
  readonly description = 'Restore an isolated AgentBridge worktree to a prior checkpoint commit. Destructive inside the isolated worktree only. args: {commit}';
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ commit: z.string().regex(/^[0-9a-fA-F]{7,40}$/) }).parse(raw);
    await this.git(['cat-file', '-e', `${args.commit}^{commit}`]);
    const ancestor = await this.runner.run('git', ['merge-base', '--is-ancestor', args.commit, 'HEAD'], { cwd: this.workspace.root, timeoutMs: 30_000 });
    if (ancestor.exitCode !== 0) throw new Error('Requested checkpoint is not an ancestor of current AgentBridge worktree HEAD');
    await this.git(['reset', '--hard', args.commit], 60_000);
    await this.git(['clean', '-fd'], 60_000);
    return { restored: true, commit: args.commit };
  }
}
