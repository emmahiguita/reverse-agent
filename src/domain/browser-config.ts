import { z } from 'zod';

const BaseSchema = z.object({
  id: z.string().min(1).max(80),
  headless: z.boolean().default(false),
  keepAlive: z.boolean().default(true),
  allowedOrigins: z.array(z.string()).default([]),
  allowRemoteEndpoint: z.boolean().default(false)
});

const PlaywrightManagedSchema = BaseSchema.extend({
  kind: z.literal('playwright-managed'),
  channel: z.enum(['chrome', 'msedge', 'chromium']).default('chrome'),
  userDataDir: z.string().min(1),
  profileDirectory: z.string().optional(),
  executablePath: z.string().optional()
});

const PlaywrightCdpSchema = BaseSchema.extend({
  kind: z.literal('playwright-cdp'),
  cdpUrl: z.string().url()
});

const SeleniumManagedSchema = BaseSchema.extend({
  kind: z.literal('selenium-managed'),
  browser: z.enum(['chrome', 'edge']).default('chrome'),
  userDataDir: z.string().min(1),
  profileDirectory: z.string().optional()
});

const SeleniumCdpSchema = BaseSchema.extend({
  kind: z.literal('selenium-cdp'),
  browser: z.enum(['chrome', 'edge']).default('chrome'),
  debuggerAddress: z.string().min(3)
});

export const BrowserConnectionConfigSchema = z.discriminatedUnion('kind', [
  PlaywrightManagedSchema,
  PlaywrightCdpSchema,
  SeleniumManagedSchema,
  SeleniumCdpSchema
]).superRefine((value, ctx) => {
  if (value.kind === 'playwright-cdp' && !value.allowRemoteEndpoint) {
    try {
      const host = new URL(value.cdpUrl).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
        ctx.addIssue({ code: 'custom', message: 'Remote CDP endpoints require allowRemoteEndpoint=true' });
      }
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid cdpUrl' });
    }
  }
  if (value.kind === 'selenium-cdp' && !value.allowRemoteEndpoint) {
    const rawHost = value.debuggerAddress.split(':')[0] ?? '';
    if (rawHost && rawHost !== '127.0.0.1' && rawHost !== 'localhost' && rawHost !== '::1') {
      ctx.addIssue({ code: 'custom', message: 'Remote CDP endpoints require allowRemoteEndpoint=true' });
    }
  }
});

export type BrowserConnectionConfig = z.infer<typeof BrowserConnectionConfigSchema>;
