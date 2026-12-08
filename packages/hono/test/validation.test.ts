import { describe, expect, it } from 'vitest';
import { refusedInput } from '../src/validation.ts';

const issue = { code: 'invalid_format', path: ['address', 'city'], message: 'Invalid city' };

describe('refusedInput', () => {
  it("reads the answers of Hono's validators", () => {
    const expected = {
      source: 'hono',
      errors: [{ path: 'address.city', message: 'Invalid city', keyword: 'invalid_format' }],
    };
    // @hono/standard-validator
    expect(refusedInput({ data: {}, error: [issue], success: false })).toEqual(expected);
    // @hono/zod-validator with Zod 3
    expect(refusedInput({ success: false, error: { issues: [issue], name: 'ZodError' } })).toEqual(
      expected,
    );
    // @hono/zod-validator with Zod 4: the issues are the message, as JSON
    expect(
      refusedInput({
        success: false,
        error: { name: 'ZodError', message: JSON.stringify([issue]) },
      }),
    ).toEqual(expected);
    // @hono/valibot-validator: path segments are objects
    expect(
      refusedInput({
        success: false,
        typed: false,
        issues: [
          { type: 'string', message: 'Invalid city', path: [{ key: 'address' }, { key: 'city' }] },
        ],
      }),
    ).toEqual({
      source: 'hono',
      errors: [{ path: 'address.city', message: 'Invalid city', keyword: 'string' }],
    });
  });

  it('leaves other answers alone', () => {
    expect(refusedInput({ error: 'Bad request' })).toBeUndefined();
    expect(refusedInput({ success: false, error: 'nope' })).toBeUndefined();
    expect(
      refusedInput({ success: false, error: { name: 'ZodError', message: 'not json' } }),
    ).toBeUndefined();
    expect(refusedInput([issue])).toBeUndefined();
    expect(refusedInput(null)).toBeUndefined();
  });
});
