import fs from 'node:fs/promises';
import path from 'node:path';
import { Workspace } from '../tools/workspace.js';

export interface RepoMapEntry {
  path: string;
  symbols: string[];
  imports: string[];
}

export interface RepoMapResult {
  filesScanned: number;
  entries: RepoMapEntry[];
  text: string;
}

const CODE_EXTENSIONS = new Set(['.kt', '.kts', '.java', '.ts', '.tsx', '.js', '.jsx', '.dart', '.py', '.rs', '.go', '.cpp', '.cc', '.c', '.h', '.hpp']);
const IGNORED_DIRS = new Set(['.git', '.gradle', 'build', 'dist', 'node_modules', '.agentbridge', '.browser-profiles', 'target', '.dart_tool']);

export class RepoMapBuilder {
  constructor(private readonly workspace: Workspace) {}

  async build(options: { maxFiles?: number; maxSymbolsPerFile?: number; maxDepth?: number } = {}): Promise<RepoMapResult> {
    const maxFiles = options.maxFiles ?? 250;
    const maxSymbols = options.maxSymbolsPerFile ?? 20;
    const maxDepth = options.maxDepth ?? 8;
    const entries: RepoMapEntry[] = [];
    const root = this.workspace.root;
    const workspace = this.workspace;

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > maxDepth || entries.length >= maxFiles) return;
      const dirents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const dirent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entries.length >= maxFiles) break;
        if (dirent.isDirectory() && IGNORED_DIRS.has(dirent.name)) continue;
        const full = path.join(dir, dirent.name);
        const relative = path.relative(root, full).replaceAll(path.sep, '/');
        if (workspace.isSensitiveRelative(relative)) continue;
        if (dirent.isDirectory()) {
          await walk(full, depth + 1);
          continue;
        }
        if (!dirent.isFile() || !CODE_EXTENSIONS.has(path.extname(dirent.name).toLowerCase())) continue;
        const stat = await fs.stat(full).catch(() => undefined);
        if (!stat || stat.size > 500_000) continue;
        const content = await fs.readFile(full, 'utf8').catch(() => '');
        const symbols = extractSymbols(content, path.extname(dirent.name).toLowerCase()).slice(0, maxSymbols);
        const imports = extractImports(content, path.extname(dirent.name).toLowerCase()).slice(0, 12);
        if (symbols.length > 0 || imports.length > 0) entries.push({ path: relative, symbols, imports });
      }
    }

    await walk(root, 0);
    const text = entries.map((entry) => {
      const lines = [`${entry.path}:`];
      for (const symbol of entry.symbols) lines.push(`  ${symbol}`);
      if (entry.imports.length > 0) lines.push(`  imports: ${entry.imports.join(', ')}`);
      return lines.join('\n');
    }).join('\n');

    return { filesScanned: entries.length, entries, text };
  }
}

function extractSymbols(content: string, ext: string): string[] {
  const output: string[] = [];
  const patterns: RegExp[] = [];
  if (['.kt', '.kts', '.java'].includes(ext)) {
    patterns.push(/^\s*(?:public\s+|private\s+|protected\s+|internal\s+|open\s+|abstract\s+|data\s+|sealed\s+|enum\s+)*(class|interface|object|enum class)\s+([A-Za-z_][\w]*)/gm);
    patterns.push(/^\s*(?:public\s+|private\s+|protected\s+|internal\s+|suspend\s+|inline\s+|override\s+|static\s+|final\s+)*(fun|[\w<>?,.\[\]]+)\s+([A-Za-z_][\w]*)\s*\([^\n]{0,180}\)/gm);
  } else if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
    patterns.push(/^\s*(?:export\s+)?(?:default\s+)?(class|interface|type|enum|function)\s+([A-Za-z_$][\w$]*)/gm);
    patterns.push(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\([^\n]{0,120}\)\s*=>/gm);
  } else if (ext === '.py') {
    patterns.push(/^\s*(class|def|async def)\s+([A-Za-z_][\w]*)\s*[(:]/gm);
  } else if (ext === '.dart') {
    patterns.push(/^\s*(?:abstract\s+|sealed\s+|base\s+|final\s+)?(class|enum|mixin|extension)\s+([A-Za-z_][\w]*)/gm);
    patterns.push(/^\s*(?:[\w<>?,.]+\s+)?([A-Za-z_][\w]*)\s*\([^\n]{0,160}\)\s*(?:async\s*)?\{/gm);
  } else if (ext === '.rs') {
    patterns.push(/^\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait|fn|mod)\s+([A-Za-z_][\w]*)/gm);
  } else if (ext === '.go') {
    patterns.push(/^\s*(type|func)\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/gm);
  } else {
    patterns.push(/^\s*(?:class|struct|enum)\s+([A-Za-z_][\w]*)/gm);
    patterns.push(/^\s*[\w:*&<>]+\s+([A-Za-z_][\w]*)\s*\([^;\n]{0,160}\)\s*\{/gm);
  }

  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      const name = match[2] ?? match[1];
      const kind = match[2] ? match[1] : 'symbol';
      if (name) output.push(`${kind} ${name}`);
      if (output.length >= 40) return unique(output);
    }
  }
  return unique(output);
}

function extractImports(content: string, ext: string): string[] {
  const output: string[] = [];
  let regex: RegExp;
  if (['.kt', '.kts', '.java', '.dart'].includes(ext)) regex = /^\s*import\s+([^;\n]+)/gm;
  else if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) regex = /(?:^\s*import[^'"\n]*from\s*|^\s*import\s*)['"]([^'"]+)['"]|require\(['"]([^'"]+)['"]\)/gm;
  else if (ext === '.py') regex = /^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm;
  else if (ext === '.rs') regex = /^\s*use\s+([^;\n]+)/gm;
  else if (ext === '.go') regex = /^\s*import\s+(?:\(|)?\s*["`]([^"`]+)["`]/gm;
  else return [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const value = match.slice(1).find(Boolean)?.trim();
    if (value) output.push(value);
    if (output.length >= 30) break;
  }
  return unique(output);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
