import path from 'node:path';
import { ProtocolParser } from '../domain/protocol.js';
import { AgentLoop, type AgentLoopOptions } from './agent-loop.js';
import { DefaultPolicyEngine } from './default-policy.js';
import { DefaultToolExecutor } from './tool-executor.js';
import { JsonlAuditLogger } from '../infrastructure/audit/jsonl-audit.js';
import { ConsoleApprovalService } from '../infrastructure/approval/console-approval.js';
import { ApplyPatchTool, DeletePathTool, ListFilesTool, MovePathTool, ReadFileTool, SearchCodeTool, WriteFileTool } from '../infrastructure/tools/filesystem-tools.js';
import { GitDiffTool, GitStatusTool } from '../infrastructure/tools/git-tools.js';
import { BuildProjectTool, LintProjectTool, RunCommandTool, TestProjectTool } from '../infrastructure/tools/project-tools.js';
import { ProcessRunner } from '../infrastructure/tools/process-runner.js';
import { DockerProcessRunner } from '../infrastructure/tools/docker-process-runner.js';
import { Workspace } from '../infrastructure/tools/workspace.js';
import { OutboundSanitizer } from '../infrastructure/security/redaction.js';
import { ClassifyErrorTool, ProjectInfoTool, RepoMapTool, VerifyProjectTool } from '../infrastructure/tools/engineering-tools.js';
import { AdbClearLogcatTool, AdbDevicesTool, AdbInstallTool, AdbLaunchTool, AdbLogcatTool, AdbScreenshotTool, AndroidDeviceCheckTool } from '../infrastructure/tools/android-tools.js';
import { ProjectDetector, type ExecutionPlatform } from '../infrastructure/project/project-detector.js';
import { GitCheckpointTool, GitRestoreCheckpointTool } from '../infrastructure/tools/checkpoint-tools.js';

export interface RuntimeOptions {
  workspaceRoot: string;
  allowShell?: boolean;
  autoApproveWrites?: boolean;
  auditFile?: string;
  trustedWorkspace?: boolean;
  allowDeviceActions?: boolean;
  sandbox?: 'host' | 'docker';
  dockerImage?: string;
  dockerNetwork?: 'none' | 'bridge';
  dockerMemory?: string;
  dockerCpus?: string;
  isolatedWorktree?: boolean;
  readOnly?: boolean;
}

export async function createRuntime(options: RuntimeOptions) {
  const workspace = new Workspace(options.workspaceRoot);
  await workspace.ensureExists();
  const hostRunner = new ProcessRunner();
  let executionRunner: ProcessRunner = hostRunner;
  let executionPlatform: ExecutionPlatform = process.platform === 'win32' ? 'win32' : 'posix';

  if (options.sandbox === 'docker') {
    if (!options.dockerImage) throw new Error('--sandbox docker requires --docker-image');
    const docker = new DockerProcessRunner({
      workspaceRoot: workspace.root,
      image: options.dockerImage,
      network: options.dockerNetwork ?? 'none',
      ...(options.dockerMemory ? { memory: options.dockerMemory } : {}),
      ...(options.dockerCpus ? { cpus: options.dockerCpus } : {})
    });
    await docker.assertAvailable();
    executionRunner = docker;
    executionPlatform = 'posix';
  }

  const project = await new ProjectDetector(workspace.root, executionPlatform).detect();
  const androidCapable = project.kind === 'android' || project.kind === 'flutter';
  const adbAvailable = androidCapable && await hostRunner.run('adb', ['version'], { cwd: workspace.root, timeoutMs: 5_000 })
    .then((result) => result.exitCode === 0)
    .catch(() => false);

  const readTools = [
    new ProjectInfoTool(workspace, executionPlatform),
    new RepoMapTool(workspace),
    new ClassifyErrorTool(),
    new ListFilesTool(workspace),
    new ReadFileTool(workspace),
    new SearchCodeTool(workspace, hostRunner),
    new GitStatusTool(workspace, hostRunner),
    new GitDiffTool(workspace, hostRunner)
  ];
  const mutationTools = options.readOnly ? [] : [
    new WriteFileTool(workspace),
    new ApplyPatchTool(workspace, hostRunner),
    new MovePathTool(workspace),
    new DeletePathTool(workspace),
    ...(options.isolatedWorktree ? [new GitCheckpointTool(workspace, hostRunner), new GitRestoreCheckpointTool(workspace, hostRunner)] : []),
    new BuildProjectTool(workspace, executionRunner, executionPlatform),
    new TestProjectTool(workspace, executionRunner, executionPlatform),
    new LintProjectTool(workspace, executionRunner, executionPlatform),
    new VerifyProjectTool(workspace, executionRunner, executionPlatform),
    ...(adbAvailable ? [
      new AdbDevicesTool(workspace, hostRunner),
      new AdbInstallTool(workspace, hostRunner),
      new AdbLaunchTool(workspace, hostRunner),
      new AdbLogcatTool(workspace, hostRunner),
      new AdbClearLogcatTool(workspace, hostRunner),
      new AdbScreenshotTool(workspace, hostRunner),
      new AndroidDeviceCheckTool(workspace, hostRunner)
    ] : []),
    new RunCommandTool(workspace, executionRunner)
  ];
  // Read-only reviewers still get non-mutating device diagnostics when available.
  const diagnosticTools = options.readOnly && adbAvailable ? [new AdbDevicesTool(workspace, hostRunner), new AdbLogcatTool(workspace, hostRunner)] : [];
  const tools = [...readTools, ...diagnosticTools, ...mutationTools];
  const policy = new DefaultPolicyEngine({
    allowShell: options.allowShell ?? false,
    autoApproveWrites: options.autoApproveWrites ?? true,
    trustedWorkspace: options.trustedWorkspace ?? false,
    allowDeviceActions: options.allowDeviceActions ?? false,
    readOnly: options.readOnly ?? false
  });
  const approvals = new ConsoleApprovalService();
  const auditFile = options.auditFile ?? path.join(workspace.root, '.agentbridge', 'audit.jsonl');
  const audit = new JsonlAuditLogger(auditFile);
  const executor = new DefaultToolExecutor(tools, policy, approvals, audit);
  const sanitizer = new OutboundSanitizer();
  return { workspace, runner: executionRunner, hostRunner, tools, policy, approvals, audit, executor, parser: new ProtocolParser(), sanitizer, executionPlatform, project, capabilities: { adb: adbAvailable, docker: options.sandbox === 'docker' } };
}

export function createAgentLoopFromRuntime(
  provider: ConstructorParameters<typeof AgentLoop>[0],
  runtime: Awaited<ReturnType<typeof createRuntime>>,
  options: AgentLoopOptions | number
): AgentLoop {
  return new AgentLoop(provider, runtime.executor, runtime.parser, runtime.audit, runtime.sanitizer, typeof options === 'number' ? { maxTurns: options } : options);
}
