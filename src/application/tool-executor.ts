import type { ApprovalService, AuditLogger, PolicyEngine, Tool, ToolExecutor } from '../domain/interfaces.js';
import type { ToolCall, ToolResult } from '../domain/protocol.js';

export class DefaultToolExecutor implements ToolExecutor {
  private readonly tools = new Map<string, Tool>();

  constructor(
    tools: Tool[],
    private readonly policy: PolicyEngine,
    private readonly approvals: ApprovalService,
    private readonly audit: AuditLogger
  ) {
    for (const tool of tools) {
      if (this.tools.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`);
      this.tools.set(tool.name, tool);
    }
  }

  catalog(): ReadonlyArray<{ name: string; description: string }> {
    return [...this.tools.values()].map(({ name, description }) => ({ name, description }));
  }

  async execute(call: ToolCall): Promise<ToolResult> {
    const tool = this.tools.get(call.tool);
    if (!tool) {
      return {
        protocol: 'reverse-agent/1.0',
        type: 'tool_error',
        id: call.id,
        tool: call.tool,
        status: 'error',
        error: `Unknown tool: ${call.tool}`
      };
    }

    const decision = await this.policy.evaluate(call);
    if (decision === 'deny') {
      await this.audit.write({ event: 'tool_denied', call });
      return {
        protocol: 'reverse-agent/1.0',
        type: 'tool_error',
        id: call.id,
        tool: call.tool,
        status: 'error',
        error: 'Denied by local policy'
      };
    }

    if (decision === 'ask' && !(await this.approvals.approve(call))) {
      await this.audit.write({ event: 'tool_rejected', call });
      return {
        protocol: 'reverse-agent/1.0',
        type: 'approval_required',
        id: call.id,
        tool: call.tool,
        status: 'approval_required',
        error: 'Human approval was not granted'
      };
    }

    const started = Date.now();
    try {
      const result = await tool.execute(call.arguments);
      const response: ToolResult = {
        protocol: 'reverse-agent/1.0',
        type: 'tool_result',
        id: call.id,
        tool: call.tool,
        status: 'success',
        result
      };
      await this.audit.write({ event: 'tool_success', durationMs: Date.now() - started, call, response });
      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const response: ToolResult = {
        protocol: 'reverse-agent/1.0',
        type: 'tool_error',
        id: call.id,
        tool: call.tool,
        status: 'error',
        error: message
      };
      await this.audit.write({ event: 'tool_error', durationMs: Date.now() - started, call, response });
      return response;
    }
  }
}
