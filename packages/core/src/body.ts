import type { CapturedBody } from './collectors.ts';
import type { BodyInput } from './recorder.ts';
import type { Redactor } from './redact.ts';

const TEXT_TYPES =
  /^(?:text\/|application\/(?:[\w.+-]+\+)?(?:json|xml|javascript|x-www-form-urlencoded|graphql|x-ndjson)\b)/i;

/** Tells whether a content type holds text that is worth keeping. */
export function isTextContentType(contentType: string | undefined): boolean {
  return contentType !== undefined && TEXT_TYPES.test(contentType.trim());
}

/**
 * Turns the captured bytes of a body into what the profile keeps: JSON and form bodies parsed
 * and redacted, other text truncated, binary bodies left out.
 */
export function captureBody(
  body: BodyInput,
  enabled: boolean,
  maxBytes: number,
  redactor: Redactor,
): CapturedBody {
  const base = {
    ...(body.contentType === undefined ? {} : { contentType: body.contentType }),
    size: body.size,
  };
  if (!enabled) return { ...base, truncated: false, omitted: 'disabled' };
  if (body.size === 0) return { ...base, truncated: false };
  if (!isTextContentType(body.contentType)) return { ...base, truncated: false, omitted: 'binary' };

  const bytes = Buffer.concat(
    body.chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)),
  );
  const truncated = body.size > maxBytes || bytes.length > maxBytes;
  const text = bytes.subarray(0, maxBytes).toString('utf8');
  const type = (body.contentType ?? '').toLowerCase();

  if (!truncated && /\bjson\b/.test(type) && !type.includes('ndjson')) {
    try {
      return { ...base, truncated, value: redactor.redactValue(JSON.parse(text)) };
    } catch {
      return { ...base, truncated, omitted: 'unparsable' };
    }
  }
  if (!truncated && type.includes('x-www-form-urlencoded')) {
    return { ...base, truncated, value: redactor.redactValue(parseQuery(text)) };
  }
  if (/\bjson\b|x-www-form-urlencoded/.test(type)) {
    // A truncated JSON or form body cannot be parsed, and its sensitive keys cannot be found.
    return { ...base, truncated, omitted: 'unparsable' };
  }
  return { ...base, truncated, text };
}

/** Parses a query string; repeated keys give arrays. */
export function parseQuery(query: string): Record<string, string | string[]> {
  const output: Record<string, string | string[]> = {};
  for (const [key, value] of new URLSearchParams(query)) {
    const existing = output[key];
    if (existing === undefined) output[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else output[key] = [existing, value];
  }
  return output;
}

/** The names of the cookies of a `Cookie` header. */
export function cookieNames(header: unknown): string[] {
  const values = Array.isArray(header) ? header : [header];
  const names: string[] = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    for (const pair of value.split(';')) {
      const name = pair.split('=', 1)[0]?.trim();
      if (name !== undefined && name !== '' && !names.includes(name)) names.push(name);
    }
  }
  return names;
}
