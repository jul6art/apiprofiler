import type { LogLevel } from '@apiprofiler/core';
import type { Context } from '@opentelemetry/api';
import type { LogRecordProcessor, ReadWriteLogRecord } from '@opentelemetry/sdk-logs';
import type { Runtime } from '../runtime.ts';
import type { ProfileSpanProcessor } from './processor.ts';

const MAX_MESSAGE = 10_000;
const TRACE_KEYS = new Set(['trace_id', 'span_id', 'trace_flags', 'traceId', 'spanId']);

/**
 * Files the log records of the logging libraries (pino, winston, bunyan, through their
 * OpenTelemetry instrumentations) in the profile of the span they were written in.
 */
export class ProfileLogProcessor implements LogRecordProcessor {
  readonly #runtime: Runtime;
  readonly #spans: ProfileSpanProcessor;

  constructor(runtime: Runtime, spans: ProfileSpanProcessor) {
    this.#runtime = runtime;
    this.#spans = spans;
  }

  onEmit(record: ReadWriteLogRecord, _context?: Context): void {
    try {
      const spanId = record.spanContext?.spanId;
      const profile =
        (spanId === undefined ? undefined : this.#spans.profileOfSpan(spanId)) ??
        this.#runtime.currentProfile();
      if (profile === undefined) return;
      const attributes = Object.fromEntries(
        Object.entries(record.attributes ?? {}).filter(([key]) => !TRACE_KEYS.has(key)),
      );
      const body = record.body;
      const message = typeof body === 'string' ? body : body === undefined ? '' : safeJson(body);
      profile.addLog({
        level: levelOf(record.severityNumber, record.severityText),
        message: message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message,
        source: record.instrumentationScope.name
          .replace(/^@opentelemetry\/(?:instrumentation-)?/, '')
          .replace(/-transport$/, ''),
        ...(spanId === undefined ? {} : { spanId }),
        ...(Object.keys(attributes).length === 0 ? {} : { context: [attributes] }),
      });
    } catch (error) {
      this.#runtime.reportError(error);
    }
  }

  async forceFlush(): Promise<void> {}

  async shutdown(): Promise<void> {}
}

/** OpenTelemetry severity numbers: 1–8 trace and debug, 9–12 info, 13–16 warn, 17 and up error. */
function levelOf(severity: number | undefined, text: string | undefined): LogLevel {
  if (severity === undefined || severity === 0) {
    const name = (text ?? '').toLowerCase();
    if (name.startsWith('err') || name === 'fatal') return 'error';
    if (name.startsWith('warn')) return 'warn';
    if (name === 'debug' || name === 'trace' || name === 'silly' || name === 'verbose')
      return 'debug';
    return 'info';
  }
  if (severity >= 17) return 'error';
  if (severity >= 13) return 'warn';
  if (severity >= 9) return 'info';
  return 'debug';
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
