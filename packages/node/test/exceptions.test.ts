import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { describeError } from '../src/exceptions.ts';

const internal = () => false;

describe('describeError', () => {
  it("describes an error of another realm (vm, Jest's environments) as an error", () => {
    const error = runInNewContext(
      "const e = new TypeError('from a vm', { cause: new Error('below') }); e.code = 'E_VM'; e",
    ) as unknown;
    expect(error instanceof Error).toBe(false);
    expect(describeError(error, internal)).toMatchObject({
      name: 'TypeError',
      message: 'from a vm',
      code: 'E_VM',
      cause: { name: 'Error', message: 'below' },
    });
  });

  it('names a value thrown that is not an error after its type', () => {
    expect(describeError('a plain string', internal)).toMatchObject({
      name: 'string',
      message: 'a plain string',
      frames: [],
    });
    expect(describeError({ reason: 'no' }, internal).name).toBe('object');
  });
});
