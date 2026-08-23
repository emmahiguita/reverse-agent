#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { ProviderConfigSchema, type ProviderConfig } from './domain/provider-config.js';
import { BrowserConnectionConfigSchema, type BrowserConnectionConfig } from './domain/browser-config.js';
import { createAgentLoopFromRuntime, createRuntime, type RuntimeOptions } from './application/runtime.js';
import { BrowserChatProvider } from './infrastructure/browser/chat-site-provider.js';
import { BrowserManager } from './infrastructure/browser/browser-manager.js';
import { ProfileDiscoveryService, type ChromiumFamily } from './infrastructure/browser/profile-discovery.js';
import { createServer } from './infrastructure/server/create-server.js';
import { GitWorktreeManager, type WorktreeSession } from './infrastructure/git/worktree-manager.js';
import { ProjectDetector } from './infrastructure/project/project-detector.js';
import { RepoMapBuilder } from './infrastructure/project/repo-map.js';
import { Workspace } from './infrastructure/tools/workspace.js';
import { RunEvidenceStore } from './infrastructure/evidence/run-evidence.js';
import { createAutomationPlan } from './application/automation-plan.js';

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  if (!command || command === 'help' || args.help) {
    printHelp();
    return;
  }

  if (command === 'inspect') {
    const workspaceRoot = required(args, 'workspace');
    const workspace = new Workspace(workspaceRoot);
    await workspace.ensureExists();
    const project = await new ProjectDetector(workspace.root).detect();
    const repoMap = await new RepoMapBuilder(workspace).build({ maxFiles: numberArg(args['max-files'], 250, 10, 1000) });
    console.log(JSON.stringify({ project, repoMap }, null, 2));
    return;
  }

  if (command === 'browser-profiles') {
    const browser = (optionalString(args.browser) ?? 'chrome') as ChromiumFamily;
    if (!['chrome', 'edge'].includes(browser)) throw new Error('--browser must be chrome or edge');
    const service = new ProfileDiscoveryService();
    const profiles = await service.discover(browser);
    console.log(`\nDiscovered ${browser.toUpperCase()} profiles (${profiles.length}):`);
    for (const p of profiles) {
      console.log(`  - [${p.directory}] "${p.name}" ${p.lastUsed ? '(last used)' : ''}`);
    }
    return;
  }

  if (command === 'browser-doctor') {
    const browserConfigFile = required(args, 'browser-config');
    const browserConfig = await loadBrowserConfig(browserConfigFile);
    const manager = new BrowserManager();
    const session = await manager.connect(browserConfig);
    try {
      const url = await session.currentUrl();
      console.log(`Successfully connected to ${browserConfig.kind} (${browserConfig.id})`);
      console.log(`Current page URL: ${url}`);
    } finally {
      await session.close();
    }
    return;
  }

  if (command === 'browser-tabs') {
    const browserConfigFile = required(args, 'browser-config');
    const browserConfig = await loadBrowserConfig(browserConfigFile);
    const manager = new BrowserManager();
    const session = await manager.connect(browserConfig);
    try {
      const url = await session.currentUrl();
      console.log(`Active tab: ${url}`);
    } finally {
      await session.close();
    }
    return;
  }

  if (command === 'browser-bootstrap' || command === 'login') {
    let browserConfig: BrowserConnectionConfig;
    if (args['browser-config']) {
      browserConfig = await loadBrowserConfig(String(args['browser-config']));
    } else {
      const providerPath = required(args, 'provider');
      const loaded = await loadProviderAndBrowser(providerPath);
      browserConfig = loaded.browserConfig;
    }

    const nonHeadlessConfig: BrowserConnectionConfig = {
      ...browserConfig,
      headless: false,
      keepAlive: true
    };

    const manager = new BrowserManager();
    const session = await manager.connect(nonHeadlessConfig);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log(`Browser opened with profile (${browserConfig.id}). Sign in if needed, then press Enter to save/close...`);
      await rl.question('');
    } finally {
      rl.close();
      await session.close();
    }
    return;
  }

  if (command === 'run') {
    const requestedWorkspace = required(args, 'workspace');
    const providerPath = required(args, 'provider');
    const taskArg = typeof args.task === 'string' ? args.task : undefined;
    const task = taskArg ?? await readTaskFromStdin();
    if (!task) throw new Error('Missing --task and stdin is empty');

    const worktreeManager = new GitWorktreeManager();
    let session: WorktreeSession | undefined;
    if (boolArg(args.worktree)) session = await worktreeManager.create(requestedWorkspace, optionalString(args['task-id']));
    const workspace = session?.workspaceRoot ?? requestedWorkspace;
    if (session) console.log(`Isolated Git worktree: ${session.worktreeRoot}\nBranch: ${session.branch}`);

    const { providerConfig, browserConfig } = await loadProviderAndBrowser(providerPath);
    const runtime = await createRuntime({ ...runtimeOptions(args, workspace), isolatedWorktree: Boolean(session) });
    const provider = new BrowserChatProvider(providerConfig, browserConfig);
    const loop = createAgentLoopFromRuntime(provider, runtime, {
      maxTurns: numberArg(args['max-turns'], 30, 1, 1000),
      requireVerification: boolArg(args['require-verify']),
      maxRepairAttempts: numberArg(args['repair-attempts'], 5, 1, 50)
    });
    try {
      const result = await loop.run(task);
      console.log(`\n=== AGENT RESULT (${result.turns} turns) ===\n${result.finalText}`);
      console.log(`Verification passed: ${result.verificationPassed}; repair attempts: ${result.repairAttempts}`);
      if (session) {
        const diff = await worktreeManager.diff(session);
        console.log(`\n=== WORKTREE STATUS ===\n${diff.status || '(clean)'}\n\n=== DIFF STAT ===\n${diff.stat || '(no diff)'}`);
      }
    } finally {
      await provider.close();
    }
    return;
  }

  if (command === 'autofix') {
    const requestedWorkspace = required(args, 'workspace');
    const providerPath = required(args, 'provider');
    const taskArg = typeof args.task === 'string' ? args.task : undefined;
    const task = taskArg ?? await readTaskFromStdin();
    if (!task) throw new Error('Missing --task and stdin is empty');

    const worktreeManager = new GitWorktreeManager();
    let session: WorktreeSession | undefined;
    if (!boolArg(args['no-worktree'])) session = await worktreeManager.create(requestedWorkspace, optionalString(args['task-id']));
    const workspace = session?.workspaceRoot ?? requestedWorkspace;
    const evidence = new RunEvidenceStore(path.resolve(requestedWorkspace), session?.id);
    await evidence.initialize({ command: 'autofix', requestedWorkspace: path.resolve(requestedWorkspace), executionWorkspace: path.resolve(workspace), task, worktree: session ?? null });

    const runtime = await createRuntime({
      ...runtimeOptions(args, workspace),
      trustedWorkspace: boolArg(args['trust-workspace']) || String(args.sandbox ?? 'host') === 'docker',
      isolatedWorktree: Boolean(session),
      auditFile: path.join(evidence.directory, 'audit.jsonl')
    });
    const project = await new ProjectDetector(runtime.workspace.root, runtime.executionPlatform).detect();
    await evidence.writeJson('project.json', project);
    const plan = createAutomationPlan(project, { device: boolArg(args['device-check']), reviewer: Boolean(optionalString(args['reviewer-provider'])), lint: boolArg(args.lint) });
    await evidence.writeJson('plan.json', plan);

    const initial = await runtime.executor.execute({
      protocol: 'reverse-agent/1.0', type: 'tool_call', id: 'autofix-initial-verify', tool: 'verify_project', arguments: { build: true, test: true, lint: boolArg(args.lint) }
    });
    await evidence.writeJson('initial-verification.json', initial);

    const { providerConfig, browserConfig } = await loadProviderAndBrowser(providerPath);
    const provider = new BrowserChatProvider(providerConfig, browserConfig);
    const maxRepairs = numberArg(args['repair-attempts'], 5, 1, 50);
    const loop = createAgentLoopFromRuntime(provider, runtime, {
      maxTurns: numberArg(args['max-turns'], 60, 1, 1000),
      requireVerification: true,
      maxRepairAttempts: maxRepairs
    });

    const enrichedTask = `${task}\n\nAUTOMATION MODE:\n- You are operating in an ${session ? 'isolated Git worktree' : 'explicitly non-isolated workspace'}.\n- The project was detected as ${project.kind}${project.applicationId ? ` (${project.applicationId})` : ''}.\n- Follow this deterministic automation plan: ${plan.map((step) => `${step.id}:${step.description}`).join(' | ')}\n- A real initial verify_project was already executed; its sanitized result follows.\n- Repair the project using concise context and finish only after a fresh verify_project returns passed=true.\n- Maximum failed verification attempts: ${maxRepairs}.\n\nINITIAL_VERIFICATION:\n${JSON.stringify(runtime.sanitizer.sanitize(initial), null, 2)}`;

    try {
      const result = await loop.run(enrichedTask);
      await evidence.writeJson('final-result.json', result);

      if (boolArg(args['device-check'])) {
        if (!runtime.capabilities.adb) throw new Error('Device check requested but Android/Flutter + adb capability was not detected.');
        const deviceResult = await runtime.executor.execute({
          protocol: 'reverse-agent/1.0', type: 'tool_call', id: 'autofix-device-check', tool: 'android_device_check',
          arguments: { waitMs: numberArg(args['device-wait-ms'], 3000, 500, 30000) }
        });
        await evidence.writeJson('device-check.json', deviceResult);
        const resultBody = typeof deviceResult.result === 'object' && deviceResult.result !== null ? deviceResult.result as Record<string, unknown> : undefined;
        if (deviceResult.status !== 'success' || resultBody?.passed !== true) throw new Error(`Android device verification failed: ${deviceResult.error ?? JSON.stringify(resultBody)}`);
      }

      let diff: { patch: string; stat: string; status: string } | undefined;
      if (session) {
        diff = await worktreeManager.diff(session);
        await evidence.writeText('changes.patch', diff.patch);
        await evidence.writeText('diff-stat.txt', diff.stat);
        await evidence.writeText('git-status.txt', diff.status);
      }

      const reviewerProviderPath = optionalString(args['reviewer-provider']);
      if (reviewerProviderPath) {
        const reviewRuntime = await createRuntime({
          ...runtimeOptions(args, workspace),
          readOnly: true,
          allowShell: false,
          allowDeviceActions: false,
          auditFile: path.join(evidence.directory, 'review-audit.jsonl')
        });
        const { providerConfig: revProviderConfig, browserConfig: revBrowserConfig } = await loadProviderAndBrowser(reviewerProviderPath);
        const reviewer = new BrowserChatProvider(revProviderConfig, revBrowserConfig);
        const reviewLoop = createAgentLoopFromRuntime(reviewer, reviewRuntime, { maxTurns: numberArg(args['reviewer-turns'], 20, 1, 100), requireVerification: false, maxRepairAttempts: 1 });
        const diffInstruction = session
          ? `Use git_diff with base=${session.baseCommit} to inspect every change, including checkpoint commits.`
          : 'Use git_diff to inspect the current changes.';
        try {
          const review = await reviewLoop.run(`You are the independent READ-ONLY reviewer. ${diffInstruction} Inspect relevant files and project_info/repo_map as needed. Do not request edits or commands. Review correctness, regressions, security, maintainability and whether the stated task was actually satisfied. Return <agent_final>APPROVED: concise reasons</agent_final> only if the change is acceptable; otherwise return <agent_final>REJECTED: concrete blocking findings</agent_final>. Original task: ${task}`);
          await evidence.writeJson('review.json', review);
          if (!/^APPROVED\b/i.test(review.finalText.trim())) throw new Error(`Independent reviewer rejected the change: ${review.finalText}`);
        } finally {
          await reviewer.close();
        }
      }

      console.log(`\n=== AUTOFIX PASS ===\n${result.finalText}`);
      console.log(`Evidence: ${evidence.directory}`);
      if (session) console.log(`Review worktree: ${session.worktreeRoot}\nBranch: ${session.branch}`);
      if (session && boolArg(args['cleanup-worktree'])) {
        await worktreeManager.cleanup(session);
        console.log('Worktree cleaned; patch/evidence retained in the original workspace .agentbridge/runs directory.');
      }
    } catch (error) {
      await evidence.writeJson('failure.json', { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined });
      console.error(`Autofix failed. Evidence: ${evidence.directory}`);
      if (session) console.error(`Worktree retained for inspection: ${session.worktreeRoot}`);
      throw error;
    } finally {
      await provider.close();
    }
    return;
  }

  if (command === 'serve') {
    const workspace = required(args, 'workspace');
    const host = String(args.host ?? '127.0.0.1');
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('For safety, the local API only binds to loopback hosts (127.0.0.1/localhost/::1).');
    const port = numberArg(args.port, 7432, 1, 65535);
    const runtime = await createRuntime(runtimeOptions(args, workspace));
    const suppliedToken = typeof args['api-token'] === 'string' ? args['api-token'] : process.env.RAB_API_TOKEN;
    const apiToken = suppliedToken || randomBytes(32).toString('base64url');
    if (apiToken.length < 24) throw new Error('API token must be at least 24 characters');
    const app = createServer({ executor: runtime.executor, workspaceRoot: runtime.workspace.root, apiToken });
    await app.listen({ host, port });
    console.log(`Reverse Agent Bridge listening on http://${host}:${port}`);
    console.log(`API bearer token: ${apiToken}`);
    if (!suppliedToken) console.log('Generated ephemeral token. Set RAB_API_TOKEN to keep a stable token across restarts.');
    return;
  }

  if (command === 'validate-provider') {
    const providerPath = required(args, 'provider');
    const loaded = await loadProviderAndBrowser(providerPath);
    console.log(JSON.stringify(loaded, null, 2));
    return;
  }

  if (command === 'doctor-provider') {
    const providerPath = required(args, 'provider');
    const { providerConfig, browserConfig } = await loadProviderAndBrowser(providerPath);
    const provider = new BrowserChatProvider(providerConfig, browserConfig);
    try {
      const report = await provider.diagnoseLocators();
      console.log(JSON.stringify(report, null, 2));
    } finally {
      await provider.close();
    }
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

type ArgMap = Record<string, string | boolean | undefined> & { help?: boolean };

function parseArgs(values: string[]): ArgMap {
  const out: ArgMap = {};
  for (let i = 0; i < values.length; i += 1) {
    const token = values[i]!;
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = values[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i += 1; }
  }
  return out;
}

function runtimeOptions(args: ArgMap, workspaceRoot: string): RuntimeOptions {
  const sandbox = String(args.sandbox ?? 'host');
  if (!['host', 'docker'].includes(sandbox)) throw new Error('--sandbox must be host or docker');
  const network = String(args['docker-network'] ?? 'none');
  if (!['none', 'bridge'].includes(network)) throw new Error('--docker-network must be none or bridge');
  const options: RuntimeOptions = {
    workspaceRoot,
    allowShell: boolArg(args['allow-shell']),
    autoApproveWrites: !boolArg(args['ask-writes']),
    trustedWorkspace: boolArg(args['trust-workspace']),
    allowDeviceActions: boolArg(args['allow-device']) || boolArg(args['device-check']),
    sandbox: sandbox as 'host' | 'docker',
    dockerNetwork: network as 'none' | 'bridge'
  };
  const dockerImage = optionalString(args['docker-image']);
  const dockerMemory = optionalString(args['docker-memory']);
  const dockerCpus = optionalString(args['docker-cpus']);
  if (dockerImage) options.dockerImage = dockerImage;
  if (dockerMemory) options.dockerMemory = dockerMemory;
  if (dockerCpus) options.dockerCpus = dockerCpus;
  return options;
}

function required(args: ArgMap, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value) throw new Error(`Missing --${key}`);
  return value;
}

function optionalString(value: string | boolean | undefined): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function boolArg(value: string | boolean | undefined): boolean {
  return value === true || value === 'true' || value === '1';
}

function numberArg(value: string | boolean | undefined, fallback: number, min: number, max: number): number {
  const result = value === undefined || value === false ? fallback : Number(value);
  if (!Number.isInteger(result) || result < min || result > max) throw new Error(`Expected integer between ${min} and ${max}, got: ${String(value)}`);
  return result;
}

export async function loadBrowserConfig(file: string): Promise<BrowserConnectionConfig> {
  const absolute = path.resolve(file);
  const raw = JSON.parse(await fs.readFile(absolute, 'utf8')) as unknown;
  const parsed = BrowserConnectionConfigSchema.parse(raw);
  if ('userDataDir' in parsed && parsed.userDataDir) {
    return { ...parsed, userDataDir: path.resolve(path.dirname(absolute), parsed.userDataDir) };
  }
  return parsed;
}

export async function loadProviderAndBrowser(providerFile: string): Promise<{ providerConfig: ProviderConfig; browserConfig: BrowserConnectionConfig }> {
  const absolute = path.resolve(providerFile);
  const raw = JSON.parse(await fs.readFile(absolute, 'utf8')) as unknown;
  const providerConfig = ProviderConfigSchema.parse(raw);

  if (providerConfig.browserRef) {
    const browserPath = path.resolve(path.dirname(absolute), providerConfig.browserRef);
    const browserConfig = await loadBrowserConfig(browserPath);
    return { providerConfig, browserConfig };
  }

  // Backward compatibility fallback for legacy provider configs without browserRef
  if (providerConfig.cdpUrl) {
    const browserConfig = BrowserConnectionConfigSchema.parse({
      id: `${providerConfig.name}-cdp`,
      kind: 'playwright-cdp',
      cdpUrl: providerConfig.cdpUrl,
      headless: providerConfig.headless ?? false,
      keepAlive: true,
      allowedOrigins: [providerConfig.url],
      allowRemoteEndpoint: false
    });
    return { providerConfig, browserConfig };
  }

  const browserConfig = BrowserConnectionConfigSchema.parse({
    id: providerConfig.name,
    kind: 'playwright-managed',
    channel: 'chrome',
    userDataDir: path.resolve(path.dirname(absolute), providerConfig.profileDir ?? '.profile'),
    headless: providerConfig.headless ?? false,
    keepAlive: true,
    allowedOrigins: [providerConfig.url],
    allowRemoteEndpoint: false
  });

  return { providerConfig, browserConfig };
}

async function readTaskFromStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  let data = '';
  for await (const chunk of process.stdin) data += String(chunk);
  return data.trim();
}

function printHelp(): void {
  console.log(`
Reverse Agent Bridge v0.4

Commands:
  inspect --workspace PATH [--max-files 250]
  browser-profiles [--browser chrome|edge]
  browser-doctor --browser-config config/browsers/chrome-ai.json
  browser-tabs --browser-config config/browsers/chrome-ai.json
  browser-bootstrap --browser-config config/browsers/chrome-ai.json
  run --workspace PATH --provider config/providers/chatgpt.json --task "..." [--worktree] [--require-verify] [--repair-attempts 5]
  autofix --workspace PATH --provider config/providers/chatgpt.json --task "..." [--repair-attempts 5] [--reviewer-provider config/providers/claude.json] [--lint] [--device-check] [--allow-device]
  serve --workspace PATH [--host 127.0.0.1] [--port 7432] [--api-token TOKEN]
  login --provider config/providers/chatgpt.json
  validate-provider --provider config/providers/chatgpt.json
  doctor-provider --provider config/providers/chatgpt.json
`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
