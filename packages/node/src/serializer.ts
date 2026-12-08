import { getRuntime } from './runtime.ts';

const watched = new WeakSet<object>();

/** What a serialized value is, in a few words: `array of 120`, `object of 8 keys`. */
export function shapeOf(value: unknown): string | undefined {
  if (Array.isArray(value)) return `array of ${value.length}`;
  if (value === null) return 'null';
  if (typeof value === 'object') {
    const keys = Object.keys(value).length;
    return `object of ${keys} key${keys === 1 ? '' : 's'}`;
  }
  return typeof value;
}

/** The size of a body, as the serializer gave it. */
export function sizeOf(payload: unknown): number | undefined {
  if (typeof payload === 'string') return Buffer.byteLength(payload);
  if (payload instanceof Uint8Array) return payload.byteLength;
  return undefined;
}

/**
 * Times Express's `res.json` (NestJS on Express answers through it): from the call to the
 * `send` it makes with the string, which gives the size. `res.json` is on the response prototype
 * every application shares: it is wrapped once, and reads the running profiler when called.
 */
export function watchExpressJson(response: object): void {
  let owner: object | null = response;
  while (owner !== null && !Object.hasOwn(owner, 'json')) owner = Object.getPrototypeOf(owner);
  if (owner === null || owner === response || watched.has(owner)) return;
  const json = (owner as { json?: unknown }).json;
  if (typeof json !== 'function') return;
  watched.add(owner);
  (owner as { json: unknown }).json = function json$(this: { send?: unknown }, ...args: unknown[]) {
    const runtime = getRuntime();
    const profile = runtime?.currentProfile();
    const send = this.send;
    if (runtime === undefined || profile === undefined || typeof send !== 'function')
      return (json as (...rest: unknown[]) => unknown).apply(this, args);
    const started = runtime.recorder.now();
    // Express 4 still takes res.json(status, body).
    const body = args.length > 1 && typeof args[0] === 'number' ? args[1] : args[0];
    Object.defineProperty(this, 'send', {
      configurable: true,
      writable: true,
      value: function send$(this: { send?: unknown }, payload: unknown, ...rest: unknown[]) {
        delete this.send;
        try {
          const bytes = sizeOf(payload);
          const shape = shapeOf(body);
          profile.addSerialization({
            serializer: 'JSON.stringify',
            ...(shape === undefined ? {} : { shape }),
            ...(bytes === undefined ? {} : { bytes }),
            startTime: started,
            durationMs: runtime.recorder.now() - started,
          });
        } catch (error) {
          runtime.reportError(error);
        }
        return (send as (...all: unknown[]) => unknown).call(this, payload, ...rest);
      },
    });
    try {
      return (json as (...rest: unknown[]) => unknown).apply(this, args);
    } finally {
      if (Object.hasOwn(this, 'send')) delete this.send;
    }
  };
}
