import { describe, expect, it } from 'vitest';
import {
  createTokenGenerator,
  generateToken,
  isProfileToken,
  TOKEN_LENGTH,
  tokenTime,
} from '../src/token.ts';

const clock = (times: number[]): (() => number) => {
  let index = 0;
  return () => times[Math.min(index++, times.length - 1)] ?? 0;
};

describe('profile tokens', () => {
  it('are 14 lowercase base 36 characters', () => {
    const token = generateToken();

    expect(TOKEN_LENGTH).toBe(14);
    expect(token).toMatch(/^[0-9a-z]{14}$/);
    expect(isProfileToken(token)).toBe(true);
  });

  it('carry the millisecond they were created in', () => {
    const at = Date.parse('2026-12-08T10:15:02.118Z');
    const next = createTokenGenerator({ now: () => at, random: () => 0 });

    expect(tokenTime(next())).toBe(at);
  });

  it('sort in chronological order', () => {
    const times = [1, 999, 36 ** 5, Date.parse('2026-12-08T10:15:02.118Z'), 36 ** 8 - 1];
    const next = createTokenGenerator({ now: clock(times), random: () => 36 ** 6 - 2 });
    const tokens = times.map(() => next());

    expect([...tokens].sort()).toEqual(tokens);
    expect(tokens.map(tokenTime)).toEqual(times);
  });

  it('strictly increase within one millisecond', () => {
    const next = createTokenGenerator({ now: () => 1_000, random: () => 5 });
    const tokens = Array.from({ length: 1_000 }, () => next());

    expect(new Set(tokens).size).toBe(tokens.length);
    expect([...tokens].sort()).toEqual(tokens);
    expect(tokens.every((token) => tokenTime(token) === 1_000)).toBe(true);
  });

  it('keep increasing when the clock goes backwards', () => {
    const next = createTokenGenerator({ now: clock([5_000, 4_000, 3_000]), random: () => 0 });
    const tokens = [next(), next(), next()];

    expect([...tokens].sort()).toEqual(tokens);
    expect(tokens.map(tokenTime)).toEqual([5_000, 5_000, 5_000]);
  });

  it('move to the next millisecond when the random part overflows', () => {
    const next = createTokenGenerator({ now: () => 7_000, random: () => 36 ** 6 - 1 });
    const first = next();
    const second = next();

    expect(tokenTime(first)).toBe(7_000);
    expect(tokenTime(second)).toBe(7_001);
    expect(second > first).toBe(true);
  });

  it('refuse a time they cannot encode', () => {
    expect(() => createTokenGenerator({ now: () => -1 })()).toThrow(RangeError);
    expect(() => createTokenGenerator({ now: () => 36 ** 8 })()).toThrow(RangeError);
  });

  it('use a fresh random part in each millisecond', () => {
    const next = createTokenGenerator({ now: clock([1, 2]), random: () => 42 });

    expect(next().slice(8)).toBe('000016');
    expect(next().slice(8)).toBe('000016');
  });
});

describe('isProfileToken', () => {
  it.each([
    ['', 'empty'],
    ['mj3q8f2k00002', 'one character short'],
    ['mj3q8f2k0000016', 'one character long'],
    ['MJ3Q8F2K000016', 'uppercase'],
    ['../../etc/pass', 'a path'],
    ['mj3q8f2k00001/', 'a separator'],
    ['mj3q8f2k00001\n', 'a newline'],
  ])('rejects %j (%s)', (value) => {
    expect(isProfileToken(value)).toBe(false);
  });

  it('rejects what is not a string', () => {
    expect(isProfileToken(42)).toBe(false);
    expect(isProfileToken(null)).toBe(false);
    expect(isProfileToken(undefined)).toBe(false);
  });

  it('makes tokenTime refuse a malformed token', () => {
    expect(() => tokenTime('../../etc/pass')).toThrow(TypeError);
  });
});
