import test from 'node:test';
import assert from 'node:assert/strict';
import type { AuditLogger, ChatProvider, DataSanitizer, ToolExecutor } from '../../src/domain/interfaces.js';
import { AgentLoop } from '../../src/application/agent-loop.js';
import { ProtocolParser } from '../../src/domain/protocol.js';
import type { ToolCall, ToolResult } from '../../src/domain/protocol.js';

class FakeProvider implements ChatProvider {
  sent: string[] = [];
  constructor(private readonly responses: string[]) {}
  async open() {}
  async bootstrap() {}
  async send(text: string) { this.sent.push(text); }
  async waitForResponse() { const value = this.responses.shift(); if (!value) throw new Error('No fake response'); return value; }
  async close() {}
}

const audit: AuditLogger = { async write() {} };
const sanitizer: DataSanitizer = { sanitize: (value) => value };

test('completion gate rejects final until verify_project passes', async () => {
  const provider = new FakeProvider([
    '<agent_final>done too early</agent_final>',
    '<agent_tool>{"protocol":"reverse-agent/1.0","type":"tool_call","id":"v1","tool":"verify_project","arguments":{}}</agent_tool>',
    '<agent_final>done verified</agent_final>'
  ]);
  const executor: ToolExecutor = {
    catalog: () => [{ name: 'verify_project', description: 'verify' }],
    async execute(call: ToolCall): Promise<ToolResult> {
      return { protocol: 'reverse-agent/1.0', type: 'tool_result', id: call.id, tool: call.tool, status: 'success', result: { passed: true, steps: [] } };
    }
  };
  const loop = new AgentLoop(provider, executor, new ProtocolParser(), audit, sanitizer, { maxTurns: 5, requireVerification: true, maxRepairAttempts: 2 });
  const result = await loop.run('fix it');
  assert.equal(result.finalText, 'done verified');
  assert.equal(result.verificationPassed, true);
  assert.equal(provider.sent.some((text) => text.includes('COMPLETION_REJECTED')), true);
});

test('repair loop aborts after configured failed verification attempts', async () => {
  const tool = (id: string) => `<agent_tool>{"protocol":"reverse-agent/1.0","type":"tool_call","id":"${id}","tool":"verify_project","arguments":{}}</agent_tool>`;
  const provider = new FakeProvider([tool('v1'), tool('v2')]);
  const executor: ToolExecutor = {
    catalog: () => [{ name: 'verify_project', description: 'verify' }],
    async execute(call: ToolCall): Promise<ToolResult> {
      return {
        protocol: 'reverse-agent/1.0', type: 'tool_result', id: call.id, tool: call.tool, status: 'success',
        result: { passed: false, steps: [{ classification: { primary: { fingerprint: 'same-failure' } } }] }
      };
    }
  };
  const loop = new AgentLoop(provider, executor, new ProtocolParser(), audit, sanitizer, { maxTurns: 5, requireVerification: true, maxRepairAttempts: 2 });
  await assert.rejects(() => loop.run('fix it'), /Repair loop exhausted/);
});
