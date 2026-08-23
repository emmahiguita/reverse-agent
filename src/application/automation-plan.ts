import type { ProjectProfile } from '../infrastructure/project/project-detector.js';

export interface AutomationPlanStep {
  id: string;
  phase: 'inspect' | 'verify' | 'repair' | 'device' | 'review' | 'report';
  description: string;
  required: boolean;
}

export function createAutomationPlan(project: ProjectProfile, options: { device: boolean; reviewer: boolean; lint: boolean }): AutomationPlanStep[] {
  const steps: AutomationPlanStep[] = [
    { id: 'inspect-project', phase: 'inspect', description: `Detect ${project.kind} project structure and build a concise repository map.`, required: true },
    { id: 'baseline-verify', phase: 'verify', description: `Run baseline build/test${options.lint ? '/lint' : ''} and classify the primary failure.`, required: true },
    { id: 'repair-loop', phase: 'repair', description: 'Read only relevant context, apply minimal patch, and iterate until verification passes.', required: true },
    { id: 'final-verify', phase: 'verify', description: 'Require verify_project passed=true after the last mutation.', required: true }
  ];
  if (options.device && (project.kind === 'android' || project.kind === 'flutter')) {
    steps.push({ id: 'device-smoke', phase: 'device', description: 'Install APK, launch app, capture logcat and reject runtime crashes.', required: false });
  }
  if (options.reviewer) steps.push({ id: 'independent-review', phase: 'review', description: 'Run a second read-only SaaS reviewer against the complete Git diff.', required: true });
  steps.push({ id: 'evidence', phase: 'report', description: 'Persist audit, project profile, verification results, patch, status and final report.', required: true });
  return steps;
}
