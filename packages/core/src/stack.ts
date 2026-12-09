import { fileURLToPath } from 'node:url';
import type { StackFrame } from './collectors.ts';

// "    at fn (file:line:column)", "    at file:line:column", "    at async fn (file:line:column)"
const FRAME = /^\s*at (?:(?:async )?(.*?) \()?(.+?):(\d+):(\d+)\)?$/;

/** Parses the frames of a V8 stack trace. Lines that are not frames are skipped. */
export function parseStack(
  stack: string | undefined,
  isInternal?: (file: string) => boolean,
): StackFrame[] {
  if (stack === undefined) return [];
  const frames: StackFrame[] = [];
  for (const line of stack.split('\n')) {
    const match = FRAME.exec(line);
    if (match === null) continue;
    const [, name, location, lineNumber, column] = match;
    const file = toPath(location ?? '');
    frames.push({
      file,
      line: Number(lineNumber),
      column: Number(column),
      ...(name === undefined || name === '' ? {} : { function: name }),
      app: isApplicationFile(file) && !(isInternal?.(file) ?? false),
    });
  }
  return frames;
}

/** Tells whether a file belongs to the application: not Node itself, not a dependency. */
export function isApplicationFile(file: string): boolean {
  return (
    file !== '' &&
    !file.startsWith('node:') &&
    !file.startsWith('internal/') &&
    // Bun's own modules, and Deno's.
    !file.startsWith('internal:') &&
    !file.startsWith('bun:') &&
    !file.startsWith('ext:') &&
    !file.includes('/node_modules/') &&
    !file.includes('\\node_modules\\') &&
    file !== 'native' &&
    !file.startsWith('<')
  );
}

function toPath(location: string): string {
  if (location.startsWith('file://')) {
    try {
      return fileURLToPath(location);
    } catch {
      return location;
    }
  }
  return location;
}
