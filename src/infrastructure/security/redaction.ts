const SENSITIVE_KEY = /(?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie|session|credential|private[_-]?key)/i;

const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, replacement: '<REDACTED_PRIVATE_KEY>' },
  { pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g, replacement: '<REDACTED_OPENAI_KEY>' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: '<REDACTED_GITHUB_TOKEN>' },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: '<REDACTED_SLACK_TOKEN>' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '<REDACTED_AWS_KEY>' },
  { pattern: /\bBearer\s+[A-Za-z0-9._~+\/-]+=*\b/gi, replacement: 'Bearer <REDACTED>' },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: '<REDACTED_JWT>' },
  {
    pattern: /\b(password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie)\b\s*[:=]\s*(["']?)[^\s,"';}]{4,}\2/gi,
    replacement: '$1=<REDACTED>'
  }
];

export function redactSecrets(value: string): string {
  let output = value;
  for (const entry of SECRET_PATTERNS) output = output.replace(entry.pattern, entry.replacement);
  return output;
}

export function redactValue(value: unknown, keyHint = ''): unknown {
  if (SENSITIVE_KEY.test(keyHint)) return '<REDACTED>';
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactValue(nested, key);
    }
    return out;
  }
  return value;
}

export class OutboundSanitizer {
  sanitize(value: unknown): unknown {
    return redactValue(value);
  }
}
