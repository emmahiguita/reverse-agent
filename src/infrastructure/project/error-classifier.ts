export type ErrorCategory =
  | 'kotlin_compilation' | 'java_compilation' | 'typescript' | 'gradle' | 'test_failure'
  | 'android_runtime' | 'python' | 'rust' | 'dependency' | 'timeout' | 'command' | 'unknown';

export interface ClassifiedError {
  category: ErrorCategory;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  code?: string;
  fingerprint: string;
}

export interface ErrorClassification {
  summary: string;
  primary?: ClassifiedError;
  errors: ClassifiedError[];
  fatal: boolean;
}

export class ErrorClassifier {
  classify(input: { stdout?: string | undefined; stderr?: string | undefined; exitCode?: number | undefined; timedOut?: boolean | undefined }): ErrorClassification {
    const text = `${input.stderr ?? ''}\n${input.stdout ?? ''}`.replace(/\r/g, '');
    const errors: ClassifiedError[] = [];
    if (input.timedOut) errors.push(make('timeout', 'Process timed out'));

    collect(errors, text, /^e:\s+(?:file:\/\/\/)?(.+?):(\d+):(\d+)\s+(.+)$/gmi, (m) => make('kotlin_compilation', m[4]!, m[1], m[2], m[3]));
    collect(errors, text, /^(.+?\.kt):(\d+):(\d+):\s*(?:error:)?\s*(.+)$/gmi, (m) => make('kotlin_compilation', m[4]!, m[1], m[2], m[3]));
    collect(errors, text, /^(.+?\.java):(\d+):\s*error:\s*(.+)$/gmi, (m) => make('java_compilation', m[3]!, m[1], m[2]));
    collect(errors, text, /^(.+?\.(?:ts|tsx))\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.+)$/gmi, (m) => make('typescript', `${m[4]}: ${m[5]}`, m[1], m[2], m[3], m[4]));
    collect(errors, text, /^error\[(E\d+)\]:\s*(.+)$/gmi, (m) => make('rust', m[2]!, undefined, undefined, undefined, m[1]));
    collect(errors, text, /^E\s+(.+?(?:AssertionError|Error|Exception).*)$/gmi, (m) => make('test_failure', m[1]!));
    collect(errors, text, /^FAILED\s+(.+)$/gmi, (m) => make('test_failure', m[1]!));
    collect(errors, text, /^FATAL EXCEPTION:\s*(.+)$/gmi, (m) => make('android_runtime', `FATAL EXCEPTION: ${m[1]}`));
    collect(errors, text, /^Caused by:\s*([\w.$]+)(?::\s*(.*))?$/gmi, (m) => make('android_runtime', `${m[1]}${m[2] ? `: ${m[2]}` : ''}`));
    collect(errors, text, /^Traceback \(most recent call last\):/gmi, () => make('python', 'Python traceback detected'));
    collect(errors, text, /^ModuleNotFoundError:\s*(.+)$/gmi, (m) => make('dependency', `ModuleNotFoundError: ${m[1]}`));
    collect(errors, text, /Could not resolve\s+([^\n]+)/gmi, (m) => make('dependency', `Could not resolve ${m[1]}`));
    collect(errors, text, /^\* What went wrong:\s*\n([^\n]+)/gmi, (m) => make('gradle', m[1]!.trim()));

    if (errors.length === 0 && (input.exitCode ?? 0) !== 0) {
      errors.push(make('command', lastMeaningfulLine(text) || `Command failed with exit code ${input.exitCode}`));
    }

    const deduped = dedupe(errors).slice(0, 20);
    const primary = deduped[0];
    return {
      summary: primary ? `${primary.category}: ${primary.message}` : 'No classified error',
      ...(primary ? { primary } : {}),
      errors: deduped,
      fatal: Boolean(input.timedOut || (input.exitCode ?? 0) !== 0 || deduped.some((error) => error.category === 'android_runtime'))
    };
  }
}

function collect(target: ClassifiedError[], text: string, regex: RegExp, factory: (match: RegExpExecArray) => ClassifiedError): void {
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    target.push(factory(match));
    if (target.length >= 50) break;
  }
}

function make(category: ErrorCategory, message: string, file?: string, line?: string | number, column?: string | number, code?: string): ClassifiedError {
  const normalizedFile = file ? cleanFile(file) : undefined;
  const normalizedMessage = message.trim().replace(/\s+/g, ' ').slice(0, 1200);
  const lineNumber = line === undefined ? undefined : Number(line);
  const columnNumber = column === undefined ? undefined : Number(column);
  const fingerprint = [category, normalizedFile ?? '', lineNumber ?? '', code ?? '', normalizedMessage.toLowerCase().slice(0, 300)].join('|');
  const result: ClassifiedError = { category, message: normalizedMessage, fingerprint };
  if (normalizedFile) result.file = normalizedFile;
  if (lineNumber !== undefined && Number.isFinite(lineNumber)) result.line = lineNumber;
  if (columnNumber !== undefined && Number.isFinite(columnNumber)) result.column = columnNumber;
  if (code) result.code = code;
  return result;
}

function cleanFile(value: string): string {
  return value.replace(/^file:\/\/\//, '').replaceAll('\\', '/').trim();
}

function dedupe(errors: ClassifiedError[]): ClassifiedError[] {
  const seen = new Set<string>();
  return errors.filter((error) => {
    if (seen.has(error.fingerprint)) return false;
    seen.add(error.fingerprint);
    return true;
  });
}

function lastMeaningfulLine(text: string): string {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  return lines.slice(-20).reverse().find((line) => /error|failed|exception|cannot|unable|unresolved|fatal/i.test(line)) ?? lines.at(-1) ?? '';
}
