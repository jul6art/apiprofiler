import type { Headers } from './collectors.ts';

/** What replaces a redacted value. */
export const REDACTED = '[redacted]';

/** Headers whose value is never stored. */
export const DEFAULT_REDACTED_HEADERS: readonly string[] = [
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'proxy-authorization',
];

/**
 * Words that make a key sensitive, wherever they appear in it and at any depth. Keys are
 * compared in lower case without separators, so `apiKey`, `api_key` and `API-KEY` all match.
 */
export const DEFAULT_SENSITIVE_KEYS: readonly string[] = ['password', 'token', 'secret', 'apikey'];

export interface RedactOptions {
  /** More headers to redact, added to the defaults. */
  readonly headers?: readonly string[];
  /** More words that make a key sensitive, added to the defaults. */
  readonly keys?: readonly string[];
}

export interface Redactor {
  isSensitiveKey(key: string): boolean;
  /** Copies headers, lower-casing their names and redacting the sensitive ones. */
  redactHeaders(headers: Readonly<Record<string, unknown>>): Headers;
  /** Copies a JSON-like value, redacting sensitive keys at every level. */
  redactValue(value: unknown): unknown;
  /** Redacts the values of sensitive query parameters in a URL or path. */
  redactUrl(url: string): string;
}

/** Below this depth a value is left out whole: keys that deep are not looked at. */
const MAX_DEPTH = 64;

const SEPARATORS = /[-_.\s]/g;

export function createRedactor(options: RedactOptions = {}): Redactor {
  const headers = new Set(
    [...DEFAULT_REDACTED_HEADERS, ...(options.headers ?? [])].map((name) => name.toLowerCase()),
  );
  const words = [...DEFAULT_SENSITIVE_KEYS, ...(options.keys ?? [])].map((word) =>
    word.toLowerCase().replace(SEPARATORS, ''),
  );
  const cache = new Map<string, boolean>();

  const isSensitiveKey = (key: string): boolean => {
    let sensitive = cache.get(key);
    if (sensitive === undefined) {
      const normalized = key.toLowerCase().replace(SEPARATORS, '');
      sensitive = words.some((word) => normalized.includes(word));
      if (cache.size < 10_000) cache.set(key, sensitive);
    }
    return sensitive;
  };

  const redactValue = (value: unknown, depth = 0): unknown => {
    if (value === null || typeof value !== 'object') return value;
    if (depth > MAX_DEPTH) return REDACTED;
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, depth + 1));
    }
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      copy[key] = isSensitiveKey(key) ? REDACTED : redactValue(item, depth + 1);
    }
    return copy;
  };

  return {
    isSensitiveKey,
    redactHeaders(input) {
      const output: Record<string, string | string[]> = {};
      for (const [rawName, value] of Object.entries(input)) {
        if (value === undefined) continue;
        const name = rawName.toLowerCase();
        if (headers.has(name)) {
          output[name] = REDACTED;
        } else if (Array.isArray(value)) {
          output[name] = value.map(String);
        } else {
          output[name] = String(value);
        }
      }
      return output;
    },
    redactValue: (value) => redactValue(value),
    redactUrl(url) {
      const queryStart = url.indexOf('?');
      if (queryStart === -1) return url;
      const hashStart = url.indexOf('#', queryStart);
      const end = hashStart === -1 ? url.length : hashStart;
      const pairs = url.slice(queryStart + 1, end).split('&');
      const redacted = pairs.map((pair) => {
        const equals = pair.indexOf('=');
        if (equals === -1) return pair;
        return isSensitiveKey(safeDecode(pair.slice(0, equals)))
          ? `${pair.slice(0, equals)}=${REDACTED}`
          : pair;
      });
      return `${url.slice(0, queryStart + 1)}${redacted.join('&')}${url.slice(end)}`;
    },
  };
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return text;
  }
}
