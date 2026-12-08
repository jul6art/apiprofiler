import { Console } from 'node:console';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { Writable } from 'node:stream';
import { formatWithOptions } from 'node:util';
import type { LogLevel } from '@apiprofiler/core';
import type { Runtime } from './runtime.ts';

const METHODS = ['log', 'info', 'debug', 'warn', 'error'] as const;
type Method = (typeof METHODS)[number];

const LEVELS: Record<Method, LogLevel> = {
  log: 'log',
  info: 'info',
  debug: 'debug',
  warn: 'warn',
  error: 'error',
};

const MAX_MESSAGE = 10_000;

/**
 * Records `console.*` calls into the current profile. The `console.*` diagnostics channels are
 * used when Node publishes them; otherwise the console methods are wrapped.
 */
export function watchConsole(runtime: Runtime): () => void {
  // Node prints a process warning with console.error: the warning itself is recorded already.
  const nodeWarning = new RegExp(`^\\(node:${process.pid}\\) (?:\\[\\w+\\] )?\\w*Warning: `);
  const record = (method: Method, args: readonly unknown[]): void => {
    const profile = runtime.currentProfile();
    if (profile === undefined) return;
    if (method === 'error' && typeof args[0] === 'string' && nodeWarning.test(args[0])) return;
    try {
      const message = formatWithOptions({ colors: false, depth: 4 }, ...args);
      const spanId = runtime.spans?.activeSpanId();
      const context = args.filter((arg) => typeof arg === 'object' && arg !== null);
      profile.addLog({
        level: LEVELS[method],
        message: message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message,
        source: 'console',
        ...(spanId === undefined ? {} : { spanId }),
        ...(context.length === 0 ? {} : { context }),
      });
    } catch (error) {
      runtime.reportError(error);
    }
  };

  if (consoleChannelsArePublished()) {
    const handlers = METHODS.map((method) => {
      const handler = (message: unknown): void => record(method, message as unknown[]);
      subscribe(`console.${method}`, handler);
      return [method, handler] as const;
    });
    return () => {
      for (const [method, handler] of handlers) unsubscribe(`console.${method}`, handler);
    };
  }

  const originals = METHODS.map((method) => {
    const original = console[method];
    console[method] = function (this: Console, ...args: unknown[]) {
      record(method, args);
      return original.apply(this, args);
    };
    return [method, original] as const;
  });
  return () => {
    for (const [method, original] of originals) console[method] = original;
  };
}

/**
 * Whether this Node publishes console calls, tried on a console that writes nowhere. Deno's
 * `node:console` publishes, but its global console, the application's, does not: under Deno the
 * methods are wrapped.
 */
function consoleChannelsArePublished(): boolean {
  if ((globalThis as { Deno?: unknown }).Deno !== undefined) return false;
  let published = false;
  const probe = (): void => {
    published = true;
  };
  subscribe('console.log', probe);
  try {
    new Console(new Writable({ write: (_chunk, _encoding, callback) => callback() })).log('');
  } finally {
    unsubscribe('console.log', probe);
  }
  return published;
}
