import { z } from 'zod';

const ArgumentsSchema = z.record(z.string(), z.unknown()).default({}).superRefine((value, ctx) => {
  const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (bytes > 1_500_000) ctx.addIssue({ code: 'custom', message: `tool arguments exceed 1500000 bytes (${bytes})` });
});

export const ToolCallSchema = z.object({
  protocol: z.literal('reverse-agent/1.0').default('reverse-agent/1.0'),
  type: z.literal('tool_call').default('tool_call'),
  id: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/),
  tool: z.string().min(1).max(64).regex(/^[a-z][a-z0-9_]*$/),
  arguments: ArgumentsSchema
});

export type ToolCall = z.infer<typeof ToolCallSchema>;

export const ToolResultSchema = z.object({
  protocol: z.literal('reverse-agent/1.0').default('reverse-agent/1.0'),
  type: z.enum(['tool_result', 'tool_error', 'approval_required']),
  id: z.string().min(1).max(128),
  tool: z.string().min(1).max(64),
  status: z.enum(['success', 'error', 'approval_required']),
  result: z.unknown().optional(),
  error: z.string().max(200_000).optional()
});

export type ToolResult = z.infer<typeof ToolResultSchema>;

export interface ParsedModelMessage {
  raw: string;
  toolCalls: ToolCall[];
  finalText?: string;
}

export interface ProtocolParserOptions {
  maxToolCallsPerMessage?: number;
  maxMessageChars?: number;
}

export class ProtocolParser {
  private readonly maxToolCallsPerMessage: number;
  private readonly maxMessageChars: number;

  constructor(options: ProtocolParserOptions = {}) {
    this.maxToolCallsPerMessage = options.maxToolCallsPerMessage ?? 8;
    this.maxMessageChars = options.maxMessageChars ?? 1_000_000;
  }

  parse(text: string): ParsedModelMessage {
    if (text.length > this.maxMessageChars) throw new Error(`Model response exceeds ${this.maxMessageChars} characters`);

    const toolCalls: ToolCall[] = [];
    const seenIds = new Set<string>();
    const toolRegex = /<agent_tool>\s*([\s\S]*?)\s*<\/agent_tool>/gi;
    for (const match of text.matchAll(toolRegex)) {
      if (toolCalls.length >= this.maxToolCallsPerMessage) {
        throw new Error(`Model requested more than ${this.maxToolCallsPerMessage} tools in one response`);
      }
      const payload = match[1];
      if (!payload) continue;
      try {
        const parsed = ToolCallSchema.parse(JSON.parse(payload));
        if (seenIds.has(parsed.id)) throw new Error(`Duplicate tool-call id: ${parsed.id}`);
        seenIds.add(parsed.id);
        toolCalls.push(parsed);
      } catch {
        // Malformed blocks are ignored. The loop will issue a protocol error if no valid action remains.
      }
    }

    const finalMatch = text.match(/<agent_final>\s*([\s\S]*?)\s*<\/agent_final>/i);
    const finalText = finalMatch?.[1]?.trim();
    return finalText ? { raw: text, toolCalls, finalText } : { raw: text, toolCalls };
  }

  formatToolResult(result: ToolResult): string {
    return `<tool_result untrusted_data="true">\n${JSON.stringify(result, null, 2)}\n</tool_result>`;
  }
}
