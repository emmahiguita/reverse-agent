import type { ToolCall, ToolResult } from './protocol.js';

export interface ChatProvider {
  open(): Promise<void>;
  bootstrap(systemContract: string): Promise<void>;
  send(text: string): Promise<void>;
  waitForResponse(): Promise<string>;
  close(): Promise<void>;
}

export interface Tool {
  readonly name: string;
  readonly description: string;
  execute(args: Record<string, unknown>): Promise<unknown>;
}

export type PermissionDecision = 'allow' | 'ask' | 'deny';

export interface PolicyEngine {
  evaluate(call: ToolCall): Promise<PermissionDecision>;
}

export interface ApprovalService {
  approve(call: ToolCall): Promise<boolean>;
}

export interface ToolExecutor {
  execute(call: ToolCall): Promise<ToolResult>;
  catalog(): ReadonlyArray<{ name: string; description: string }>;
}

export interface AuditLogger {
  write(event: Record<string, unknown>): Promise<void>;
}

export interface DataSanitizer {
  sanitize(value: unknown): unknown;
}
