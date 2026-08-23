import path from 'node:path';
import { ProcessRunner, type ProcessResult, type RunOptions } from './process-runner.js';

export interface DockerSandboxOptions {
  workspaceRoot: string;
  image: string;
  network?: 'none' | 'bridge';
  memory?: string;
  cpus?: string;
}

/**
 * Executes agent-controlled build/shell commands inside an ephemeral Docker container.
 * Host-only trusted utilities (git/rg/adb) should continue using a normal ProcessRunner.
 */
export class DockerProcessRunner extends ProcessRunner {
  private readonly host = new ProcessRunner();
  private readonly root: string;

  constructor(private readonly options: DockerSandboxOptions) {
    super();
    this.root = path.resolve(options.workspaceRoot);
  }

  async assertAvailable(): Promise<void> {
    const result = await this.host.run('docker', ['version', '--format', '{{.Server.Version}}'], { cwd: this.root, timeoutMs: 20_000 });
    if (result.exitCode !== 0) throw new Error(`Docker sandbox requested but Docker is unavailable: ${result.stderr || result.stdout}`);
  }

  override async run(command: string, args: string[], options: RunOptions): Promise<ProcessResult> {
    const relative = path.relative(this.root, path.resolve(options.cwd));
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Docker runner cwd must remain inside workspace');
    const containerCwd = relative ? `/workspace/${relative.replaceAll(path.sep, '/')}` : '/workspace';
    const dockerArgs = this.baseArgs(containerCwd);
    dockerArgs.push(this.options.image, command, ...args);
    const hostOptions: RunOptions = { cwd: this.root };
    if (options.timeoutMs !== undefined) hostOptions.timeoutMs = options.timeoutMs;
    if (options.input !== undefined) hostOptions.input = options.input;
    const result = await this.host.run('docker', dockerArgs, hostOptions);
    return { ...result, command: `[docker:${this.options.image}] ${[command, ...args].join(' ')}` };
  }

  override async runShell(command: string, cwd: string, timeoutMs = 120_000): Promise<ProcessResult> {
    const relative = path.relative(this.root, path.resolve(cwd));
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Docker runner cwd must remain inside workspace');
    const containerCwd = relative ? `/workspace/${relative.replaceAll(path.sep, '/')}` : '/workspace';
    const dockerArgs = this.baseArgs(containerCwd);
    dockerArgs.push(this.options.image, '/bin/sh', '-lc', command);
    const result = await this.host.run('docker', dockerArgs, { cwd: this.root, timeoutMs });
    return { ...result, command: `[docker:${this.options.image}] ${command}` };
  }

  private baseArgs(containerCwd: string): string[] {
    const args = [
      'run', '--rm', '--init',
      '--network', this.options.network ?? 'none',
      '--security-opt', 'no-new-privileges',
      '--cap-drop', 'ALL',
      '-v', `${this.root}:/workspace`,
      '-w', containerCwd
    ];
    if (this.options.memory) args.push('--memory', this.options.memory);
    if (this.options.cpus) args.push('--cpus', this.options.cpus);
    return args;
  }
}
