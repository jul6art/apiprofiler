import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { SecurityCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PassportInstrumentation } from '../src/otel/passport.ts';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { listen, waitForProfile } from './helpers.ts';

type Middleware = (
  request: IncomingMessage,
  response: ServerResponse,
  next: (error?: unknown) => void,
) => void;
interface Passport {
  use(name: string, strategy: object): void;
  authenticate(strategy: string | string[], options: object): Middleware;
  Strategy: new () => {
    success(user: object): void;
    fail(status: number): void;
  };
}

const passport = createRequire(import.meta.url)('passport') as Passport;
const storage = new MemoryStorage();
let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;

/** Signs in whoever sends an `x-user` header. */
class HeaderStrategy extends passport.Strategy {
  name = 'header';
  authenticate(request: IncomingMessage): void {
    const user = request.headers['x-user'];
    if (typeof user === 'string') this.success({ username: user });
    else this.fail(401);
  }
}

beforeAll(async () => {
  // What the preload does when the application loads passport.
  const [definition] = new PassportInstrumentation().getModuleDefinitions();
  definition?.patch?.(passport as unknown as Record<string, unknown>);
  passport.use('header', new HeaderStrategy());
  passport.use('anonymous', new HeaderStrategy());
  runtime = start({ storage, port: 7416 }) as Runtime;
  app = await listen((request, response) => {
    const strategies = request.url === '/both' ? ['header', 'anonymous'] : 'header';
    passport.authenticate(strategies, { session: false })(request, response, () => {
      response.end('signed in');
    });
  });
});

afterAll(async () => {
  await app.close();
  await runtime.stop();
});

describe('the passport instrumentation', () => {
  it('records the strategy a request is tried with, signed in or not', async () => {
    const signedIn = await fetch(`${app.url}/me`, { headers: { 'x-user': 'ada' } });
    expect(await signedIn.text()).toBe('signed in');
    const first = await waitForProfile(storage, signedIn.headers.get('x-debug-token'));
    expect(first.collectors['security']).toMatchObject({ strategies: ['header'] });

    const refused = await fetch(`${app.url}/both`);
    expect(refused.status).toBe(401);
    await refused.text();
    const second = await waitForProfile(storage, refused.headers.get('x-debug-token'));
    expect(second.collectors['security'] as SecurityCollector).toEqual({
      roles: [],
      strategies: ['header', 'anonymous'],
    });
  });

  it('wraps passport once', () => {
    const authenticate = (passport as unknown as { Authenticator: { prototype: object } })
      .Authenticator.prototype;
    const before = (authenticate as { authenticate: unknown }).authenticate;
    const [definition] = new PassportInstrumentation().getModuleDefinitions();
    definition?.patch?.(passport as unknown as Record<string, unknown>);
    expect((authenticate as { authenticate: unknown }).authenticate).toBe(before);
  });
});
