/**
 * Turns any JavaScript value into a JSON tree that the UI and the MCP server can show.
 *
 * Strings, finite numbers, booleans and `null` stay as they are. Every other value becomes a
 * tagged node (`{ t: … }`), so an object of the application can never be mistaken for a node.
 */
export type SerializedValue = string | number | boolean | null | SerializedNode;

export type SerializedNode =
  | { readonly t: 'undefined' }
  | { readonly t: 'number'; readonly value: string }
  | { readonly t: 'bigint'; readonly value: string }
  | { readonly t: 'symbol'; readonly value: string }
  | { readonly t: 'string'; readonly value: string; readonly length: number }
  | { readonly t: 'function'; readonly name: string }
  | { readonly t: 'date'; readonly value: string }
  | { readonly t: 'regexp'; readonly value: string }
  | { readonly t: 'buffer'; readonly length: number; readonly preview: string }
  | {
      readonly t: 'error';
      readonly name: string;
      readonly message: string;
      readonly stack?: string;
    }
  | { readonly t: 'circular' }
  /** A property with a getter, which is not run: it may query, count or throw. */
  | { readonly t: 'getter' }
  | { readonly t: 'depth'; readonly class?: string }
  | { readonly t: 'redacted' }
  | {
      readonly t: 'array';
      readonly items: readonly SerializedValue[];
      readonly more?: number;
    }
  | {
      readonly t: 'set';
      readonly items: readonly SerializedValue[];
      readonly more?: number;
    }
  | {
      readonly t: 'map';
      readonly entries: readonly (readonly [SerializedValue, SerializedValue])[];
      readonly more?: number;
    }
  | {
      readonly t: 'object';
      readonly class?: string;
      readonly props: Readonly<Record<string, SerializedValue>>;
      readonly more?: number;
    };

export interface SerializeOptions {
  readonly maxDepth?: number;
  readonly maxItems?: number;
  readonly maxString?: number;
  /** Keys whose value must not be kept. */
  readonly isSensitiveKey?: (key: string) => boolean;
}

const DEFAULTS = { maxDepth: 6, maxItems: 100, maxString: 10_000 };

export function serialize(value: unknown, options: SerializeOptions = {}): SerializedValue {
  const maxDepth = options.maxDepth ?? DEFAULTS.maxDepth;
  const maxItems = options.maxItems ?? DEFAULTS.maxItems;
  const maxString = options.maxString ?? DEFAULTS.maxString;
  const isSensitiveKey = options.isSensitiveKey ?? (() => false);
  const seen = new Set<object>();

  // A value that throws when looked at (a revoked proxy throws on instanceof and Array.isArray) is
  // described as the error it throws: the rest of the value, and the log it belongs to, are kept.
  const walk = (input: unknown, depth: number): SerializedValue => {
    try {
      return walkValue(input, depth);
    } catch (error) {
      return {
        t: 'error',
        name: error instanceof Error ? error.name : 'Error',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const walkValue = (input: unknown, depth: number): SerializedValue => {
    switch (typeof input) {
      case 'string':
        return input.length > maxString
          ? { t: 'string', value: input.slice(0, maxString), length: input.length }
          : input;
      case 'number':
        return Number.isFinite(input) ? input : { t: 'number', value: String(input) };
      case 'boolean':
        return input;
      case 'undefined':
        return { t: 'undefined' };
      case 'bigint':
        return { t: 'bigint', value: input.toString() };
      case 'symbol':
        return { t: 'symbol', value: input.toString() };
      case 'function':
        return { t: 'function', name: input.name };
    }

    if (input === null) {
      return null;
    }

    const object = input as object;
    if (object instanceof Date) {
      return {
        t: 'date',
        value: Number.isNaN(object.getTime()) ? 'Invalid Date' : object.toISOString(),
      };
    }
    if (object instanceof RegExp) {
      return { t: 'regexp', value: object.toString() };
    }
    // An error of another realm (vm, Jest's environments) is no instanceof this one's Error.
    if (object instanceof Error || Object.prototype.toString.call(object) === '[object Error]') {
      const error = object as Error;
      return {
        t: 'error',
        name: String(error.name),
        message: String(error.message),
        ...(typeof error.stack === 'string' ? { stack: error.stack } : {}),
      };
    }
    if (ArrayBuffer.isView(object) && !(object instanceof DataView)) {
      const bytes = new Uint8Array(object.buffer, object.byteOffset, object.byteLength);
      return {
        t: 'buffer',
        length: bytes.length,
        preview: Buffer.from(bytes.subarray(0, 32)).toString('hex'),
      };
    }
    if (seen.has(object)) {
      return { t: 'circular' };
    }
    if (depth >= maxDepth) {
      const name = className(object);
      return name === undefined ? { t: 'depth' } : { t: 'depth', class: name };
    }

    seen.add(object);
    try {
      if (Array.isArray(object)) {
        const items = object.slice(0, maxItems).map((item) => walk(item, depth + 1));
        return withMore({ t: 'array' as const, items }, object.length - items.length);
      }
      if (object instanceof Set) {
        const items: SerializedValue[] = [];
        for (const item of object) {
          if (items.length >= maxItems) break;
          items.push(walk(item, depth + 1));
        }
        return withMore({ t: 'set' as const, items }, object.size - items.length);
      }
      if (object instanceof Map) {
        const entries: (readonly [SerializedValue, SerializedValue])[] = [];
        for (const [key, item] of object) {
          if (entries.length >= maxItems) break;
          const sensitive = typeof key === 'string' && isSensitiveKey(key);
          entries.push([
            walk(key, depth + 1),
            sensitive ? { t: 'redacted' } : walk(item, depth + 1),
          ]);
        }
        return withMore({ t: 'map' as const, entries }, object.size - entries.length);
      }

      const props: Record<string, SerializedValue> = {};
      const keys = Object.keys(object);
      for (const key of keys.slice(0, maxItems)) {
        props[key] = isSensitiveKey(key)
          ? { t: 'redacted' }
          : isAccessor(object, key)
            ? { t: 'getter' }
            : walk(readProperty(object, key), depth + 1);
      }
      const name = className(object);
      const node =
        name === undefined
          ? { t: 'object' as const, props }
          : { t: 'object' as const, class: name, props };
      return withMore(node, keys.length - Math.min(keys.length, maxItems));
    } finally {
      seen.delete(object);
    }
  };

  return walk(value, 0);
}

function withMore<T extends object>(node: T, more: number): T {
  return more > 0 ? { ...node, more } : node;
}

/**
 * A property read through a getter: left unrun, as util.inspect leaves it, since running it from
 * the profiler could change what the application does (a lazy relation that queries, a counter).
 */
function isAccessor(object: object, key: string): boolean {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    return descriptor !== undefined && descriptor.get !== undefined;
  } catch {
    return false;
  }
}

function readProperty(object: object, key: string): unknown {
  try {
    return (object as Record<string, unknown>)[key];
  } catch (error) {
    return error;
  }
}

/** Name of the class of an object, or nothing for a plain object. */
function className(object: object): string | undefined {
  const prototype: unknown = Object.getPrototypeOf(object);
  if (prototype === null || prototype === Object.prototype) {
    return undefined;
  }
  const name = (prototype as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === 'string' && name !== '' && name !== 'Object' ? name : undefined;
}
