import { z } from 'zod';
import type { Tool } from '../../domain/interfaces.js';
import { ErrorClassifier } from '../project/error-classifier.js';
import { ProjectDetector, type CommandSpec, type ExecutionPlatform } from '../project/project-detector.js';
import { RepoMapBuilder } from '../project/repo-map.js';
import { ProcessRunner } from './process-runner.js';
import { Workspace } from './workspace.js';

export class ProjectInfoTool implements Tool {
  readonly name = 'project_info';
  readonly description = 'Detect project type, languages, modules, Android metadata and available build/test/lint toolchain. args: {}';
  constructor(private readonly workspace: Workspace, private readonly executionPlatform: ExecutionPlatform) {}
  async execute(): Promise<unknown> {
    return new ProjectDetector(this.workspace.root, this.executionPlatform).detect();
  }
}

export class RepoMapTool implements Tool {
  readonly name = 'repo_map';
  readonly description = 'Return a concise Aider-style repository map with important symbols/imports instead of dumping entire files. args: {maxFiles?, maxSymbolsPerFile?, maxDepth?}';
  constructor(private readonly workspace: Workspace) {}
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({
      maxFiles: z.number().int().min(10).max(1000).default(250),
      maxSymbolsPerFile: z.number().int().min(1).max(50).default(20),
      maxDepth: z.number().int().min(1).max(16).default(8)
    }).parse(raw);
    return new RepoMapBuilder(this.workspace).build(args);
  }
}

export class ClassifyErrorTool implements Tool {
  readonly name = 'classify_error';
  readonly description = 'Classify compiler/test/runtime output into concise structured errors. args: {stdout?, stderr?, exitCode?, timedOut?}';
  private readonly classifier = new ErrorClassifier();
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({
      stdout: z.string().max(200_000).default(''),
      stderr: z.string().max(200_000).default(''),
      exitCode: z.number().int().optional(),
      timedOut: z.boolean().default(false)
    }).parse(raw);
    return this.classifier.classify(args);
  }
}

export class VerifyProjectTool implements Tool {
  readonly name = 'verify_project';
  readonly description = 'Run project build, tests and optional lint using detected toolchain; returns a completion gate with structured failures. args: {build?, test?, lint?, timeoutMs?}';
  private readonly classifier = new ErrorClassifier();

  constructor(
    private readonly workspace: Workspace,
    private readonly runner: ProcessRunner,
    private readonly executionPlatform: ExecutionPlatform
  ) {}

  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({
      build: z.boolean().default(true),
      test: z.boolean().default(true),
      lint: z.boolean().default(false),
      timeoutMs: z.number().int().positive().max(1_800_000).default(600_000)
    }).parse(raw);
    const project = await new ProjectDetector(this.workspace.root, this.executionPlatform).detect();
    const requested: Array<{ phase: 'build' | 'test' | 'lint'; spec: CommandSpec }> = [];
    if (args.build && project.commands.build) requested.push({ phase: 'build', spec: project.commands.build });
    if (args.test && project.commands.test) requested.push({ phase: 'test', spec: project.commands.test });
    if (args.lint && project.commands.lint) requested.push({ phase: 'lint', spec: project.commands.lint });

    if (requested.length === 0) throw new Error(`No supported verification commands detected for project kind: ${project.kind}`);

    const steps: Array<Record<string, unknown>> = [];
    let passed = true;
    for (const { phase, spec } of requested) {
      const result = await this.runner.runShell(spec.command, this.workspace.root, args.timeoutMs);
      const classification = this.classifier.classify(result);
      const ok = result.exitCode === 0 && !result.timedOut;
      steps.push({ phase, label: spec.label, command: spec.command, ok, result, classification });
      if (!ok) {
        passed = false;
        break;
      }
    }
    return {
      passed,
      project: { kind: project.kind, applicationId: project.applicationId, buildSystem: project.buildSystem },
      steps,
      summary: passed ? 'All requested verification gates passed.' : 'Verification failed. Repair the classified primary error and run verify_project again.'
    };
  }
}
