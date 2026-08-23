import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Tool } from '../../domain/interfaces.js';
import { Workspace } from './workspace.js';
import { ProcessRunner } from './process-runner.js';

export class ListFilesTool implements Tool {
  readonly name = 'list_files';
  readonly description = 'List files/directories inside the workspace. args: {path?: string, depth?: number, maxEntries?: number}';
  constructor(private readonly workspace: Workspace) {}

  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ path: z.string().default('.'), depth: z.number().int().min(0).max(8).default(2), maxEntries: z.number().int().min(1).max(2000).default(500) }).parse(raw);
    const root = await this.workspace.resolveExisting(args.path);
    const workspace = this.workspace;
    const output: string[] = [];
    await walk(root, 0);
    return output;

    async function walk(dir: string, level: number): Promise<void> {
      if (output.length >= args.maxEntries || level > args.depth) return;
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries.sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name))) {
        if (output.length >= args.maxEntries) break;
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build' || entry.name === '.gradle') continue;
        const full = path.join(dir, entry.name);
        const rootRelative = path.relative(workspace.root, full).replaceAll(path.sep, '/');
        if (workspace.isSensitiveRelative(rootRelative)) continue;
        const rel = path.relative(root, full).replaceAll(path.sep, '/');
        output.push(`${entry.isDirectory() ? 'd' : 'f'} ${rel}`);
        if (entry.isDirectory() && entry.name !== '.git') await walk(full, level + 1);
      }
    }
  }
}

export class ReadFileTool implements Tool {
  readonly name = 'read_file';
  readonly description = 'Read a bounded UTF-8 slice inside the workspace. Defaults to 120 lines (SWE-agent-style concise ACI). args: {path, startLine?: 1-based, endLine?: inclusive, maxLines?, maxBytes?}';
  constructor(private readonly workspace: Workspace) {}

  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ path: z.string().min(1), startLine: z.number().int().positive().default(1), endLine: z.number().int().positive().optional(), maxLines: z.number().int().min(1).max(500).default(120), maxBytes: z.number().int().positive().max(1_000_000).default(200_000) }).parse(raw);
    const file = await this.workspace.resolveExisting(args.path);
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error('Target is not a file');
    if (stat.size > args.maxBytes) throw new Error(`File exceeds maxBytes (${stat.size} > ${args.maxBytes})`);
    const content = await fs.readFile(file, 'utf8');
    const lines = content.split(/\r?\n/);
    const requestedEnd = args.endLine ?? (args.startLine + args.maxLines - 1);
    const end = Math.min(requestedEnd, lines.length);
    const start = Math.min(args.startLine, end + 1);
    return {
      path: args.path,
      startLine: start,
      endLine: end,
      totalLines: lines.length,
      content: lines.slice(start - 1, end).map((line: string, i: number) => `${start + i}: ${line}`).join('\n')
    };
  }
}

export class SearchCodeTool implements Tool {
  readonly name = 'search_code';
  readonly description = 'Search workspace text using ripgrep. args: {query, glob?: string, maxResults?: number}';
  constructor(private readonly workspace: Workspace, private readonly runner: ProcessRunner) {}

  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ query: z.string().min(1).max(500), glob: z.string().max(300).optional(), maxResults: z.number().int().min(1).max(500).default(100) }).parse(raw);
    const rgArgs = ['--line-number', '--column', '--no-heading', '--color', 'never', '--hidden', '--glob', '!.git/**', '--glob', '!.agentbridge/**', '--glob', '!.browser-profiles/**', '--glob', '!.ssh/**', '--glob', '!.gnupg/**', '--glob', '!.aws/**', '--glob', '!.azure/**', '--glob', '!.kube/**', '--glob', '!node_modules/**', '--glob', '!build/**', '--glob', '!dist/**'];
    if (args.glob) rgArgs.push('--glob', args.glob);
    // Secret exclusions are appended last so a caller-provided glob cannot re-include them.
    rgArgs.push('--glob', '!.env', '--glob', '!.env.*', '--glob', '!*.pem', '--glob', '!*.key', '--glob', '!*.p12', '--glob', '!*.pfx', '--glob', '!*.jks', '--glob', '!*.keystore', '--glob', '!credentials.json', '--glob', '!service-account.json', '--glob', '!id_rsa', '--glob', '!id_ed25519');
    rgArgs.push('--max-count', String(args.maxResults), '--', args.query, '.');
    try {
      const result = await this.runner.run('rg', rgArgs, { cwd: this.workspace.root, timeoutMs: 30_000 });
      if (![0, 1].includes(result.exitCode)) throw new Error(result.stderr || `rg exited ${result.exitCode}`);
      return { engine: 'ripgrep', matches: result.stdout ? result.stdout.split(/\r?\n/).filter(Boolean).slice(0, args.maxResults) : [] };
    } catch (error) {
      if (!isMissingExecutable(error)) throw error;
      return { engine: 'node-fallback', matches: await fallbackSearch(this.workspace, args.query, args.glob, args.maxResults) };
    }
  }
}

export class WriteFileTool implements Tool {
  readonly name = 'write_file';
  readonly description = 'Create or replace a UTF-8 text file inside the workspace. args: {path, content}';
  constructor(private readonly workspace: Workspace) {}

  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ path: z.string().min(1), content: z.string().max(2_000_000) }).parse(raw);
    const file = await this.workspace.resolveForWrite(args.path);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, args.content, 'utf8');
    return { path: args.path, bytes: Buffer.byteLength(args.content) };
  }
}

export class ApplyPatchTool implements Tool {
  readonly name = 'apply_patch';
  readonly description = 'Apply a unified Git-compatible patch inside the workspace. args: {patch}';
  constructor(private readonly workspace: Workspace, private readonly runner: ProcessRunner) {}

  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ patch: z.string().min(1).max(2_000_000) }).parse(raw);
    await validatePatchPaths(args.patch, this.workspace);
    const check = await this.runner.run('git', ['apply', '--check', '--whitespace=nowarn', '-'], { cwd: this.workspace.root, timeoutMs: 30_000, input: args.patch });
    if (check.exitCode !== 0) throw new Error(`Patch validation failed:\n${check.stderr || check.stdout}`);
    const apply = await this.runner.run('git', ['apply', '--whitespace=nowarn', '-'], { cwd: this.workspace.root, timeoutMs: 30_000, input: args.patch });
    if (apply.exitCode !== 0) throw new Error(`Patch apply failed:\n${apply.stderr || apply.stdout}`);
    return { applied: true };
  }
}

async function validatePatchPaths(patch: string, workspace: Workspace): Promise<void> {
  for (const line of patch.split(/\r?\n/)) {
    if (!line.startsWith('+++ ') && !line.startsWith('--- ')) continue;
    const file = line.slice(4).split('\t')[0]?.trim() ?? '';
    if (file === '/dev/null') continue;
    const normalized = file.replace(/^[ab]\//, '');
    if (path.isAbsolute(normalized) || normalized.split(/[\\/]/).includes('..') || normalized.startsWith('.git/')) {
      throw new Error(`Unsafe patch path: ${file}`);
    }
    await workspace.resolveForWrite(normalized);
  }
}

export class MovePathTool implements Tool {
  readonly name = 'move_path';
  readonly description = 'Move or rename a file/directory inside the workspace. Requires approval. args: {from, to}';
  constructor(private readonly workspace: Workspace) {}

  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ from: z.string().min(1), to: z.string().min(1) }).parse(raw);
    const source = await this.workspace.resolveExisting(args.from);
    const destination = await this.workspace.resolveForWrite(args.to);
    if (source === this.workspace.root || destination === this.workspace.root) throw new Error('Workspace root cannot be moved');
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.rename(source, destination);
    return { moved: true, from: args.from, to: args.to };
  }
}

export class DeletePathTool implements Tool {
  readonly name = 'delete_path';
  readonly description = 'Delete a file or directory inside the workspace. Requires approval. args: {path, recursive?: boolean}';
  constructor(private readonly workspace: Workspace) {}

  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ path: z.string().min(1), recursive: z.boolean().default(false) }).parse(raw);
    const target = await this.workspace.resolveExisting(args.path);
    if (target === this.workspace.root) throw new Error('Workspace root cannot be deleted');
    const stat = await fs.lstat(target);
    if (stat.isDirectory() && !args.recursive) {
      await fs.rmdir(target);
    } else {
      await fs.rm(target, { recursive: args.recursive, force: false });
    }
    return { deleted: true, path: args.path, recursive: args.recursive };
  }
}


async function fallbackSearch(workspace: Workspace, query: string, glob: string | undefined, maxResults: number): Promise<string[]> {
  const results: string[] = [];
  const regex = safeRegex(query);
  const ignored = new Set(['.git', '.agentbridge', '.browser-profiles', '.ssh', '.gnupg', '.aws', '.azure', '.kube', 'node_modules', 'build', 'dist', '.gradle', 'target']);
  const extFilter = globToExtension(glob);
  async function walk(dir: string): Promise<void> {
    if (results.length >= maxResults) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (results.length >= maxResults) break;
      if (entry.isDirectory() && ignored.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const relative = path.relative(workspace.root, full).replaceAll(path.sep, '/');
      if (workspace.isSensitiveRelative(relative)) continue;
      if (entry.isDirectory()) { await walk(full); continue; }
      if (!entry.isFile() || (extFilter && !relative.endsWith(extFilter))) continue;
      const stat = await fs.stat(full).catch(() => undefined);
      if (!stat || stat.size > 1_000_000) continue;
      const text = await fs.readFile(full, 'utf8').catch(() => '');
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && results.length < maxResults; i += 1) {
        const line = lines[i]!;
        regex.lastIndex = 0;
        const match = regex.exec(line);
        if (match) results.push(`${relative}:${i + 1}:${(match.index ?? 0) + 1}:${line.slice(0, 500)}`);
      }
    }
  }
  await walk(workspace.root);
  return results;
}

function safeRegex(query: string): RegExp {
  try { return new RegExp(query, 'i'); }
  catch { return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
}

function globToExtension(glob: string | undefined): string | undefined {
  if (!glob) return undefined;
  const match = glob.match(/^\*\.(\w+)$/);
  return match ? `.${match[1]}` : undefined;
}

function isMissingExecutable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT';
}
