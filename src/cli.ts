#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { ProviderConfigSchema } from './domain/provider-config.js';
import { createAgentLoopFromRuntime, createRuntime, type RuntimeOptions } from './application/runtime.js';
import { UniversalBrowserProvider } from './infrastructure/browser/universal-browser-provider.js';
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

    const providerConfig = await loadProvider(providerPath);
    const runtime = await createRuntime({ ...runtimeOptions(args, workspace), isolatedWorktree: Boolean(session) });
    const provider = new UniversalBrowserProvider(providerConfig);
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

    const provider = new UniversalBrowserProvider(await loadProvider(providerPath));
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
        const reviewer = new UniversalBrowserProvider(await loadProvider(reviewerProviderPath));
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

  if (command === 'login') {
    const providerPath = required(args, 'provider');
    const providerConfig = await loadProvider(providerPath);
    const provider = new UniversalBrowserProvider(providerConfig);
    await provider.openForLogin();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      await rl.question('Browser opened with persistent profile. Sign in if needed, then press Enter to save/close...');
    } finally {
      rl.close();
      await provider.close();
    }
    return;
  }

  if (command === 'validate-provider') {
    const providerPath = required(args, 'provider');
    const config = await loadProvider(providerPath);
    console.log(JSON.stringify(config, null, 2));
    return;
  }

  if (command === 'doctor-provider') {
    const providerPath = required(args, 'provider');
    const config = await loadProvider(providerPath);
    const provider = new UniversalBrowserProvider(config);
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

async function loadProvider(file: string) {
  const absolute = path.resolve(file);
  const raw = JSON.parse(await fs.readFile(absolute, 'utf8')) as unknown;
  const parsed = ProviderConfigSchema.parse(raw);
  return { ...parsed, profileDir: path.resolve(path.dirname(absolute), parsed.profileDir) };
}

async function readTaskFromStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  let data = '';
  for await (const chunk of process.stdin) data += String(chunk);
  return data.trim();
}

function printHelp(): void {
  console.log(`
Reverse Agent Bridge

Commands:
  inspect --workspace PATH [--max-files 250]
  run --workspace PATH --provider provider.json --task "..." [--worktree] [--require-verify] [--repair-attempts 5]
  autofix --workspace PATH --provider provider.json --task "..." [--repair-attempts 5] [--reviewer-provider reviewer.json] [--lint] [--device-check] [--allow-device]
  serve --workspace PATH [--host 127.0.0.1] [--port 7432] [--api-token TOKEN]
  login --provider provider.json
  validate-provider --provider provider.json
  doctor-provider --provider provider.json

Execution safety:
  --worktree                    run in an isolated temporary Git worktree
  --sandbox docker              execute model-controlled build/shell commands in Docker
  --docker-image IMAGE          required with Docker sandbox
  --docker-network none|bridge  default: none
  --docker-memory 4g            optional resource limit
  --docker-cpus 2               optional resource limit
  --trust-workspace             allow build/test without approval
  --allow-shell                 permit run_command after approval
  --allow-device                permit mutating ADB tools after approval

Recommended autonomous repair:
  npm run dev -- autofix --workspace /path/to/project --provider config/providers/my-chat.json --task "Fix the failing build" --trust-workspace

For untrusted repositories, omit --trust-workspace (approval is required) or prefer --sandbox docker --docker-image <toolchain-image>.
`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
