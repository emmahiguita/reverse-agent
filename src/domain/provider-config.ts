import { z } from 'zod';

const LocatorSchema = z.object({
  kind: z.enum(['testId', 'role', 'css', 'text', 'placeholder', 'label']),
  value: z.string().min(1).optional(),
  role: z.string().min(1).optional(),
  namePattern: z.string().min(1).optional(),
  attribute: z.string().regex(/^data-[a-z0-9_-]+$/i).optional()
}).superRefine((locator, ctx) => {
  if (locator.kind === 'role' && !locator.role) {
    ctx.addIssue({ code: 'custom', message: 'role locator requires role' });
  }
  if (locator.kind !== 'role' && !locator.value) {
    ctx.addIssue({ code: 'custom', message: `${locator.kind} locator requires value` });
  }
  if (locator.attribute && locator.kind !== 'testId') {
    ctx.addIssue({ code: 'custom', message: 'attribute is only valid for testId locators' });
  }
});

export const ProviderConfigSchema = z.object({
  name: z.string().min(1).max(80),
  url: z.url(),
  profileDir: z.string().min(1),
  headless: z.boolean().default(false),
  cdpUrl: z.string().min(1).optional(),
  composer: z.array(LocatorSchema).min(1).max(20),
  send: z.array(LocatorSchema).max(20).default([]),
  assistantMessages: z.array(LocatorSchema).max(20).default([]),
  generationIndicators: z.array(LocatorSchema).max(20).default([]),
  timeouts: z.object({
    navigationMs: z.number().int().positive().max(300_000).default(60_000),
    responseMs: z.number().int().positive().max(900_000).default(180_000),
    stableMs: z.number().int().positive().max(30_000).default(1_800)
  }).default({ navigationMs: 60_000, responseMs: 180_000, stableMs: 1_800 })
});

export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;
export type LocatorConfig = z.infer<typeof LocatorSchema>;
