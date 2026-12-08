import { randomInt } from 'node:crypto';

/**
 * A profile token: 8 characters of time, then 6 random characters, all lowercase base 36.
 *
 * The time part is the creation time in milliseconds, padded to a fixed width, so the
 * lexicographic order of tokens (and of the files named after them) is their chronological
 * order. 8 characters hold every millisecond until 2059. The random part keeps the tokens of
 * several processes apart when they share a profile folder: 36^6 values per millisecond.
 */
const BASE = 36;
const TIME_LENGTH = 8;
const RANDOM_LENGTH = 6;
const RANDOM_LIMIT = BASE ** RANDOM_LENGTH;
const MAX_TIME = BASE ** TIME_LENGTH - 1;
const TOKEN_PATTERN = /^[0-9a-z]{14}$/;

/** Length of a profile token, in characters. */
export const TOKEN_LENGTH: number = TIME_LENGTH + RANDOM_LENGTH;

export interface TokenGeneratorOptions {
  /** Current time in milliseconds since the epoch. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** A random integer in `[0, limit)`. Defaults to `crypto.randomInt`. */
  readonly random?: (limit: number) => number;
}

export type TokenGenerator = () => string;

/**
 * Creates a token generator whose tokens strictly increase, in the order they are generated.
 *
 * Two tokens of the same millisecond, or of a clock that went backwards, reuse the last time
 * and increment the random part; when it overflows, the time moves one millisecond ahead.
 */
export function createTokenGenerator(options: TokenGeneratorOptions = {}): TokenGenerator {
  const now = options.now ?? Date.now;
  const random = options.random ?? ((limit: number) => randomInt(limit));
  let lastTime = -1;
  let lastRandom = 0;

  return () => {
    let time = Math.floor(now());
    let suffix: number;

    if (time > lastTime) {
      suffix = random(RANDOM_LIMIT);
    } else {
      time = lastTime;
      suffix = lastRandom + 1;
      if (suffix >= RANDOM_LIMIT) {
        time += 1;
        suffix = random(RANDOM_LIMIT);
      }
    }

    if (time < 0 || time > MAX_TIME) {
      throw new RangeError(`Cannot encode the time ${time} in a profile token`);
    }

    lastTime = time;
    lastRandom = suffix;

    return (
      time.toString(BASE).padStart(TIME_LENGTH, '0') +
      suffix.toString(BASE).padStart(RANDOM_LENGTH, '0')
    );
  };
}

/** Generates a profile token with the process-wide generator. */
export const generateToken: TokenGenerator = createTokenGenerator();

/**
 * Tells whether a value is a well-formed profile token.
 *
 * Tokens name files in the profile folder: anything that reaches the storage from a URL or
 * from the MCP server must pass this check first.
 */
export function isProfileToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value);
}

/** Returns the creation time of a token, in milliseconds since the epoch. */
export function tokenTime(token: string): number {
  if (!isProfileToken(token)) {
    throw new TypeError(`Not a profile token: ${JSON.stringify(token)}`);
  }

  return Number.parseInt(token.slice(0, TIME_LENGTH), BASE);
}
