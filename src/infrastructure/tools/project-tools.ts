import { z } from 'zod';
import type { Tool } from '../../domain/interfaces.js';
import { ErrorClassifier } from '../project/error-classifier.js';
import { ProjectDetector, type ExecutionPlatform } from '../project/project-detector.js';
import { ProcessRunner } from './process-runner.js';
import { Workspace } from './workspace.js';

export class RunCommandTool implements Tool {
  readonly name = 'run_command';
  readonly description = 'Run a shell command in the workspace execution environment. High-risk commands are denied by policy. args: {command, timeoutMs?}';
  constructor(private readonly workspace: Workspace, private readonly runner: ProcessRunner) {}
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ command: z.string().min(1).max(5000), timeoutMs: z.number().int().positive().max(900_000).default(120_000) }).parse(raw);
    const result = await this.runner.runShell(args.command, this.workspace.root, args.timeoutMs);
    return { result, classification: new ErrorClassifier().classify(result) };
  }
}

export class BuildProjectTool implements Tool {
  readonly name = 'build_project';
  readonly description = 'Detect the project and run its canonical build command, returning structured error classification. args: {timeoutMs?}';
  constructor(private readonly workspace: Workspace, private readonly runner: ProcessRunner, private readonly executionPlatform: ExecutionPlatform) {}
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ timeoutMs: z.number().int().positive().max(1_800_000).default(600_000) }).parse(raw);
    const profile = await new ProjectDetector(this.workspace.root, this.executionPlatform).detect();
    const spec = profile.commands.build;
    if (!spec) throw new Error(`No supported build command detected for project kind: ${profile.kind}`);
    const result = await this.runner.runShell(spec.command, this.workspace.root, args.timeoutMs);
    return { detected: spec.label, project: profile.kind, command: spec.command, passed: result.exitCode === 0 && !result.timedOut, result, classification: new ErrorClassifier().classify(result) };
  }
}

export class TestProjectTool implements Tool {
  readonly name = 'test_project';
  readonly description = 'Detect the project and run its canonical tests/static validation, returning structured error classification. args: {timeoutMs?}';
  constructor(private readonly workspace: Workspace, private readonly runner: ProcessRunner, private readonly executionPlatform: ExecutionPlatform) {}
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ timeoutMs: z.number().int().positive().max(1_800_000).default(600_000) }).parse(raw);
    const profile = await new ProjectDetector(this.workspace.root, this.executionPlatform).detect();
    const spec = profile.commands.test;
    if (!spec) throw new Error(`No supported test command detected for project kind: ${profile.kind}`);
    const result = await this.runner.runShell(spec.command, this.workspace.root, args.timeoutMs);
    return { detected: spec.label, project: profile.kind, command: spec.command, passed: result.exitCode === 0 && !result.timedOut, result, classification: new ErrorClassifier().classify(result) };
  }
}

export class LintProjectTool implements Tool {
  readonly name = 'lint_project';
  readonly description = 'Detect the project and run its canonical lint/static-analysis command when available. args: {timeoutMs?}';
  constructor(private readonly workspace: Workspace, private readonly runner: ProcessRunner, private readonly executionPlatform: ExecutionPlatform) {}
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ timeoutMs: z.number().int().positive().max(1_800_000).default(600_000) }).parse(raw);
    const profile = await new ProjectDetector(this.workspace.root, this.executionPlatform).detect();
    const spec = profile.commands.lint;
    if (!spec) throw new Error(`No supported lint command detected for project kind: ${profile.kind}`);
    const result = await this.runner.runShell(spec.command, this.workspace.root, args.timeoutMs);
    return { detected: spec.label, project: profile.kind, command: spec.command, passed: result.exitCode === 0 && !result.timedOut, result, classification: new ErrorClassifier().classify(result) };
  }
}
