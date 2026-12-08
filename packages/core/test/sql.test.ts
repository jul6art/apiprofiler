import { describe, expect, it } from 'vitest';
import { normalizeQuery, redactQueryParams } from '../src/index.ts';

describe('normalizeQuery', () => {
  it('replaces literals and collapses white space', () => {
    expect(
      normalizeQuery("SELECT * FROM users\n  WHERE id = 42 AND name = 'O''Brien' AND ok = true"),
    ).toBe('SELECT * FROM users WHERE id = ? AND name = ? AND ok = ?');
  });

  it('keeps placeholders, identifiers with digits and quoted identifiers', () => {
    expect(normalizeQuery('SELECT "t1"."col2" FROM t1 WHERE a = $1 AND b = :name AND c = ?')).toBe(
      'SELECT "t1"."col2" FROM t1 WHERE a = $1 AND b = :name AND c = ?',
    );
  });

  it('folds lists of values', () => {
    expect(normalizeQuery('SELECT * FROM t WHERE id IN (1, 2, 3)')).toBe(
      'SELECT * FROM t WHERE id IN (?)',
    );
    expect(normalizeQuery('SELECT * FROM t WHERE id IN ($1, $2)')).toBe(
      'SELECT * FROM t WHERE id IN (?)',
    );
  });
});

describe('redactQueryParams', () => {
  const sensitive = (key: string) => /password|token/i.test(key);

  it('redacts parameters compared to sensitive columns', () => {
    expect(
      redactQueryParams(
        'SELECT * FROM users WHERE email = $1 AND password = $2',
        ['a@b', 'p'],
        sensitive,
        'X',
      ),
    ).toEqual(['a@b', 'X']);
    expect(
      redactQueryParams(
        'UPDATE users SET "token" = ?, name = ? WHERE id = ?',
        ['t', 'n', 1],
        sensitive,
        'X',
      ),
    ).toEqual(['X', 'n', 1]);
  });

  it('redacts parameters inserted into sensitive columns', () => {
    expect(
      redactQueryParams(
        'INSERT INTO users (email, password_hash) VALUES ($1, $2)',
        ['a@b', 'h'],
        sensitive,
        'X',
      ),
    ).toEqual(['a@b', 'X']);
    expect(
      redactQueryParams(
        'INSERT INTO users (`password`, email) VALUES (?, ?)',
        ['p', 'a@b'],
        sensitive,
        'X',
      ),
    ).toEqual(['X', 'a@b']);
  });

  it('leaves other parameters alone', () => {
    expect(redactQueryParams('SELECT $1::int', [1], sensitive, 'X')).toEqual([1]);
  });
});

describe('sensitiveParamPositions', () => {
  it('gives the positions of the sensitive parameters of a statement', async () => {
    const { sensitiveParamPositions } = await import('../src/index.ts');
    const sensitive = (key: string) => /password|token/i.test(key);
    expect(
      sensitiveParamPositions('UPDATE users SET token = ?, name = ? WHERE password = ?', sensitive),
    ).toEqual([0, 2]);
    expect(sensitiveParamPositions('SELECT 1', sensitive)).toEqual([]);
  });
});
