import Fastify from 'fastify';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { ToolExecutor } from '../../domain/interfaces.js';
import { ToolCallSchema } from '../../domain/protocol.js';

export interface ServerOptions {
  executor: ToolExecutor;
  workspaceRoot: string;
  apiToken: string;
}

export function createServer(options: ServerOptions) {
  if (options.apiToken.length < 24) throw new Error('Local API token must be at least 24 characters');
  const app = Fastify({ logger: true, bodyLimit: 2_500_000, requestTimeout: 120_000 });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    return payload;
  });

  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host ?? '';
    if (!isLoopbackHostHeader(host)) {
      return reply.code(403).send({ error: 'Host header rejected' });
    }

    const origin = request.headers.origin;
    if (origin && !isLoopbackOrigin(origin)) {
      return reply.code(403).send({ error: 'Browser origin rejected' });
    }

    if (!request.url.startsWith('/v1/')) return;
    const authorization = request.headers.authorization;
    const provided = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!safeEqual(provided, options.apiToken)) {
      return reply.code(401).send({ error: 'Unauthorized' });
    }
  });

  app.get('/health', async () => ({
    ok: true,
    service: 'reverse-agent-bridge',
    protocol: 'reverse-agent/1.0'
  }));

  app.get('/v1/tools', async () => ({ tools: options.executor.catalog() }));

  app.post<{ Params: { name: string }; Body: Record<string, unknown> }>('/v1/tools/:name', async (request, reply) => {
    const parsed = ToolCallSchema.safeParse({
      protocol: 'reverse-agent/1.0',
      type: 'tool_call',
      id: randomUUID(),
      tool: request.params.name,
      arguments: request.body ?? {}
    });
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const result = await options.executor.execute(parsed.data);
    return result.status === 'success' ? result : reply.code(result.status === 'approval_required' ? 409 : 400).send(result);
  });

  return app;
}

function safeEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isLoopbackHostHeader(host: string): boolean {
  const normalized = host.toLowerCase();
  return /^localhost(?::\d+)?$/.test(normalized) ||
    /^127(?:\.\d{1,3}){3}(?::\d+)?$/.test(normalized) ||
    /^\[::1\](?::\d+)?$/.test(normalized);
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.hostname === 'localhost' || url.hostname === '::1' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  } catch {
    return false;
  }
}
