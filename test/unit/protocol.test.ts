import test from 'node:test';
import assert from 'node:assert/strict';
import { ProtocolParser } from '../../src/domain/protocol.js';

test('protocol parser extracts valid tool call', () => {
  const parser = new ProtocolParser();
  const parsed = parser.parse(`<agent_tool>{"protocol":"reverse-agent/1.0","type":"tool_call","id":"x-1","tool":"read_file","arguments":{"path":"a.ts"}}</agent_tool>`);
  assert.equal(parsed.toolCalls.length, 1);
  assert.equal(parsed.toolCalls[0]?.tool, 'read_file');
});

test('protocol formatter marks tool results as untrusted data', () => {
  const parser = new ProtocolParser();
  const output = parser.formatToolResult({
    protocol: 'reverse-agent/1.0',
    type: 'tool_result',
    id: 'x-1',
    tool: 'read_file',
    status: 'success',
    result: { content: 'hello' }
  });
  assert.match(output, /untrusted_data="true"/);
});

test('protocol limits tool fan-out per model message', () => {
  const parser = new ProtocolParser({ maxToolCallsPerMessage: 1 });
  const one = `<agent_tool>{"id":"a","tool":"read_file","arguments":{}}</agent_tool>`;
  const two = `<agent_tool>{"id":"b","tool":"read_file","arguments":{}}</agent_tool>`;
  assert.throws(() => parser.parse(one + two), /more than 1 tools/);
});
