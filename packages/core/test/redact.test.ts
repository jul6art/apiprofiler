import { describe, expect, it } from 'vitest';
import { createRedactor, REDACTED } from '../src/index.ts';

describe('createRedactor', () => {
  const redactor = createRedactor();

  it('finds sensitive words anywhere in a key, whatever the case and separators', () => {
    for (const key of [
      'password',
      'userPassword',
      'api_key',
      'API-KEY',
      'apiKey',
      'csrfToken',
      'client_secret',
    ]) {
      expect(redactor.isSensitiveKey(key)).toBe(true);
    }
    for (const key of ['email', 'name', 'page']) {
      expect(redactor.isSensitiveKey(key)).toBe(false);
    }
  });

  it('redacts the default headers and lower-cases names', () => {
    expect(
      redactor.redactHeaders({
        Authorization: 'Bearer x',
        Cookie: 'a=1',
        'set-cookie': ['a=1'],
        'X-Api-Key': 'k',
        'Proxy-Authorization': 'p',
        Accept: 'application/json',
        'x-multi': ['a', 'b'],
        'x-number': 3,
        'x-undefined': undefined,
      }),
    ).toEqual({
      authorization: REDACTED,
      cookie: REDACTED,
      'set-cookie': REDACTED,
      'x-api-key': REDACTED,
      'proxy-authorization': REDACTED,
      accept: 'application/json',
      'x-multi': ['a', 'b'],
      'x-number': '3',
    });
  });

  it('redacts sensitive keys at every level of a value', () => {
    expect(
      redactor.redactValue({ user: { name: 'a', password: 'p' }, items: [{ token: 't' }], n: 1 }),
    ).toEqual({ user: { name: 'a', password: REDACTED }, items: [{ token: REDACTED }], n: 1 });
  });

  it('leaves out whole what is too deep to be looked at', () => {
    const nested = (depth: number): unknown => {
      let value: unknown = { password: 'hunter2', name: 'a' };
      for (let level = 0; level < depth; level++) value = level % 2 === 0 ? { value } : [value];
      return value;
    };
    for (const depth of [0, 10, 63, 64, 65, 66, 200]) {
      expect(JSON.stringify(redactor.redactValue(nested(depth)))).not.toContain('hunter2');
    }
    expect(JSON.stringify(redactor.redactValue(nested(64)))).toContain('"name":"a"');
    expect(JSON.stringify(redactor.redactValue(nested(65)))).toContain(REDACTED);
  });

  it('redacts sensitive query parameters of a URL', () => {
    expect(redactor.redactUrl('/login?user=a&password=p&next=%2F#top')).toBe(
      `/login?user=a&password=${REDACTED}&next=%2F#top`,
    );
    expect(redactor.redactUrl('/plain')).toBe('/plain');
    expect(redactor.redactUrl('/a?flag&api%5Fkey=1')).toBe(`/a?flag&api%5Fkey=${REDACTED}`);
  });

  it('adds configured headers and keys to the defaults', () => {
    const custom = createRedactor({ headers: ['X-Session'], keys: ['ssn'] });
    expect(custom.redactHeaders({ 'x-session': 's', authorization: 'a' })).toEqual({
      'x-session': REDACTED,
      authorization: REDACTED,
    });
    expect(custom.isSensitiveKey('userSSN')).toBe(true);
    expect(custom.isSensitiveKey('password')).toBe(true);
  });
});
