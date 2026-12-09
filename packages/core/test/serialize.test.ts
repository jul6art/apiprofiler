import { describe, expect, it } from 'vitest';
import { serialize } from '../src/index.ts';

describe('serialize', () => {
  it('keeps JSON primitives as they are', () => {
    expect(serialize('text')).toBe('text');
    expect(serialize(42)).toBe(42);
    expect(serialize(true)).toBe(true);
    expect(serialize(null)).toBe(null);
  });

  it('tags the values JSON cannot hold', () => {
    expect(serialize(undefined)).toEqual({ t: 'undefined' });
    expect(serialize(Number.NaN)).toEqual({ t: 'number', value: 'NaN' });
    expect(serialize(10n)).toEqual({ t: 'bigint', value: '10' });
    expect(serialize(Symbol('s'))).toEqual({ t: 'symbol', value: 'Symbol(s)' });
    expect(serialize(function named() {})).toEqual({ t: 'function', name: 'named' });
    expect(serialize(new Date(0))).toEqual({ t: 'date', value: '1970-01-01T00:00:00.000Z' });
    expect(serialize(/a+/g)).toEqual({ t: 'regexp', value: '/a+/g' });
    expect(serialize(Buffer.from('hi'))).toEqual({ t: 'buffer', length: 2, preview: '6869' });
  });

  it('tags every object, with its class when it has one', () => {
    class User {
      name = 'Ada';
    }
    expect(serialize({ a: 1 })).toEqual({ t: 'object', props: { a: 1 } });
    expect(serialize(new User())).toEqual({ t: 'object', class: 'User', props: { name: 'Ada' } });
    expect(serialize([1, 'two'])).toEqual({ t: 'array', items: [1, 'two'] });
    expect(serialize(new Set([1]))).toEqual({ t: 'set', items: [1] });
    expect(serialize(new Map([['k', 1]]))).toEqual({ t: 'map', entries: [['k', 1]] });
  });

  it('serializes errors with their stack', () => {
    const error = new TypeError('bad');
    expect(serialize(error)).toEqual({
      t: 'error',
      name: 'TypeError',
      message: 'bad',
      stack: error.stack,
    });
  });

  it('marks cycles but not values seen twice', () => {
    const shared = { x: 1 };
    const cyclic: Record<string, unknown> = { shared, again: shared };
    cyclic['self'] = cyclic;
    expect(serialize(cyclic)).toEqual({
      t: 'object',
      props: {
        shared: { t: 'object', props: { x: 1 } },
        again: { t: 'object', props: { x: 1 } },
        self: { t: 'circular' },
      },
    });
  });

  it('bounds depth, items and strings', () => {
    expect(serialize({ a: { b: { c: 1 } } }, { maxDepth: 2 })).toEqual({
      t: 'object',
      props: { a: { t: 'object', props: { b: { t: 'depth' } } } },
    });
    expect(serialize([1, 2, 3], { maxItems: 2 })).toEqual({ t: 'array', items: [1, 2], more: 1 });
    expect(serialize('abcdef', { maxString: 3 })).toEqual({ t: 'string', value: 'abc', length: 6 });
  });

  it('redacts sensitive keys of objects and maps', () => {
    const isSensitiveKey = (key: string) => key === 'password';
    expect(serialize({ password: 'p', user: 'u' }, { isSensitiveKey })).toEqual({
      t: 'object',
      props: { password: { t: 'redacted' }, user: 'u' },
    });
    expect(serialize(new Map([['password', 'p']]), { isSensitiveKey })).toEqual({
      t: 'map',
      entries: [['password', { t: 'redacted' }]],
    });
  });

  it('runs no getter: it may throw, query or count', () => {
    let reads = 0;
    const object = {
      plain: 1,
      get broken(): string {
        throw new Error('nope');
      },
      get counted(): number {
        reads += 1;
        return reads;
      },
    };
    expect(serialize(object)).toEqual({
      t: 'object',
      props: { plain: 1, broken: { t: 'getter' }, counted: { t: 'getter' } },
    });
    expect(reads).toBe(0);
    // A property that throws when read, as a revoked proxy's, is described, not thrown.
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(() => serialize({ proxy })).not.toThrow();
  });
});
