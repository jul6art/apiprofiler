import { readFile } from 'node:fs/promises';
import type {
  CodeSnippet,
  ExceptionDetails,
  ExceptionRecord,
  MutableProfile,
} from '@apiprofiler/core';
import { parseStack } from '@apiprofiler/core';

const MAX_STACK = 20_000;
const MAX_CAUSES = 5;
const SNIPPET_CONTEXT = 5;

/** Describes an error for the exception panel, with its chain of causes. */
export function describeError(
  error: unknown,
  isInternal: (file: string) => boolean,
  depth = 0,
): ExceptionDetails {
  // An error of another realm (vm, Jest's test environments) is no instanceof this one's Error.
  const isError =
    error instanceof Error || Object.prototype.toString.call(error) === '[object Error]';
  const fields = (isError ? error : {}) as Partial<Error> & { code?: unknown };
  const name = isError ? String(fields.name ?? 'Error') : typeof error;
  const message = isError ? String(fields.message ?? '') : safeString(error);
  const stack = isError && typeof fields.stack === 'string' ? fields.stack : '';
  const code = fields.code;
  const cause = fields.cause;
  return {
    name,
    message,
    stack: stack.length > MAX_STACK ? `${stack.slice(0, MAX_STACK)}…` : stack,
    frames: parseStack(stack, isInternal).slice(0, 50),
    ...(typeof code === 'string' || typeof code === 'number' ? { code: String(code) } : {}),
    ...(cause !== undefined && depth < MAX_CAUSES
      ? { cause: describeError(cause, isInternal, depth + 1) }
      : {}),
  };
}

/** Adds the code around the first frame of the application to each exception of a profile. */
export async function addSnippets(profile: MutableProfile): Promise<void> {
  const exception = profile.collectors['exception'] as { errors: ExceptionRecord[] } | undefined;
  if (exception === undefined || exception.errors.length === 0) return;
  const files = new Map<string, Promise<string[] | undefined>>();
  const lines = (file: string): Promise<string[] | undefined> => {
    let content = files.get(file);
    if (content === undefined) {
      content = readFile(file, 'utf8').then(
        (text) => text.split(/\r?\n/),
        () => undefined,
      );
      files.set(file, content);
    }
    return content;
  };

  const withSnippet = async <T extends ExceptionDetails>(record: T): Promise<T> => {
    const frame = record.frames.find((candidate) => candidate.app);
    const cause = record.cause === undefined ? undefined : await withSnippet(record.cause);
    let snippet: CodeSnippet | undefined;
    if (frame !== undefined) {
      const content = await lines(frame.file);
      if (content !== undefined && frame.line <= content.length) {
        const firstLine = Math.max(1, frame.line - SNIPPET_CONTEXT);
        const lastLine = Math.min(content.length, frame.line + SNIPPET_CONTEXT);
        snippet = {
          file: frame.file,
          firstLine,
          line: frame.line,
          lines: content
            .slice(firstLine - 1, lastLine)
            .map((line) => (line.length > 300 ? `${line.slice(0, 300)}…` : line)),
        };
      }
    }
    return {
      ...record,
      ...(snippet === undefined ? {} : { snippet }),
      ...(cause === undefined ? {} : { cause }),
    };
  };

  profile.collectors['exception'] = {
    ...exception,
    errors: await Promise.all(exception.errors.map(withSnippet)),
  };
}

function safeString(value: unknown): string {
  try {
    return typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  } catch {
    return String(value);
  }
}
