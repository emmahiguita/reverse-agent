import { spawn } from 'node:child_process';

export interface ProcessResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface RunOptions {
  cwd: string;
  timeoutMs?: number;
  input?: string;
  env?: NodeJS.ProcessEnv;
}

const SENSITIVE_ENV_NAME = /(?:token|secret|password|passwd|pwd|api[_-]?key|authorization|cookie|credential|private[_-]?key)/i;

export class ProcessRunner {
  async run(command: string, args: string[], options: RunOptions): Promise<ProcessResult> {
    const started = Date.now();
    const timeoutMs = options.timeoutMs ?? 120_000;
    const env = sanitizeEnvironment(options.env ?? process.env);
    return await new Promise<ProcessResult>((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: options.cwd,
        env,
        shell: false,
        windowsHide: true
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 1000);
      }, timeoutMs);

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => { stdout += chunk; });
      child.stderr.on('data', (chunk: string) => { stderr += chunk; });
      child.on('error', (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code: number | null) => {
        clearTimeout(timer);
        resolve({
          command: [command, ...args].join(' '),
          exitCode: code ?? -1,
          stdout: trimOutput(stdout),
          stderr: trimOutput(stderr),
          durationMs: Date.now() - started,
          timedOut
        });
      });
      if (options.input !== undefined) {
        child.stdin.write(options.input);
        child.stdin.end();
      }
    });
  }

  async runShell(command: string, cwd: string, timeoutMs = 120_000): Promise<ProcessResult> {
    if (process.platform === 'win32') {
      return this.run('cmd.exe', ['/d', '/s', '/c', command], { cwd, timeoutMs });
    }
    return this.run('/bin/sh', ['-lc', command], { cwd, timeoutMs });
  }
}

export function sanitizeEnvironment(input: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_ENV_NAME.test(key)) continue;
    if (value !== undefined) out[key] = value;
  }
  out.CI = out.CI ?? '1';
  out.GIT_TERMINAL_PROMPT = '0';
  return out;
}

function trimOutput(value: string, maxChars = 80_000): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, 40_000)}\n...<truncated ${value.length - maxChars} chars>...\n${value.slice(-40_000)}`;
}
