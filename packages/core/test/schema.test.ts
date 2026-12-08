import { readFile } from 'node:fs/promises';
import AjvModule from 'ajv';
import { describe, expect, it } from 'vitest';
import type { Profile } from '../src/index.ts';
import { createTestRecorder } from './helpers.ts';

const SCHEMA = new URL('../profile.schema.json', import.meta.url);
const SCRIPT = new URL('../../../scripts/schema.mjs', import.meta.url).href;
// Ajv is a CommonJS module whose class is its default export.
const Ajv = ((AjvModule as unknown as { default?: typeof AjvModule }).default ??
  AjvModule) as unknown as new (
  options: object,
) => {
  compile(schema: object): ((data: unknown) => boolean) & { errors?: unknown };
};

/** A profile with every built-in panel the recorder can fill on its own. */
async function richProfile(): Promise<Profile> {
  const { recorder, storage, clock } = createTestRecorder();
  const profile = recorder.open({ type: 'request' });
  profile.setRequest({
    method: 'POST',
    url: '/orders?page=2',
    headers: { host: 'localhost', 'content-type': 'application/json' },
    ip: '127.0.0.1',
  });
  profile.setRoute('/orders', 'createOrder', { id: '7' });
  profile.routes = [{ method: 'POST', path: '/orders', handler: 'createOrder' }];
  profile.setUser({ username: 'ada', roles: ['admin'] });
  profile.addGuardDecision({
    name: 'RolesGuard',
    decision: 'granted',
    startTime: clock.now,
    durationMs: 1,
  });
  profile.addAuthStrategy('jwt');
  profile.addQuery({
    system: 'postgresql',
    statement: 'SELECT * FROM orders WHERE id = $1',
    params: [7],
    startTime: clock.now,
    durationMs: 2,
  });
  profile.addHttpCall({
    method: 'POST',
    url: 'https://hooks.slack.com/services/T0/B0/x',
    status: 200,
    startTime: clock.now,
    durationMs: 30,
  });
  profile.addLog({ level: 'warn', message: 'slow', source: 'console' });
  profile.addException({
    name: 'TypeError',
    message: 'boom',
    stack: 'TypeError: boom',
    frames: [{ function: 'createOrder', file: '/app/orders.js', line: 12, column: 3, app: true }],
    source: 'handler',
  });
  profile.addDump({ order: 7 }, undefined, 'order');
  profile.addCacheCall({
    system: 'redis',
    operation: 'get',
    startTime: clock.now,
    durationMs: 1,
    hit: true,
  });
  profile.addMessage({
    system: 'kafka',
    operation: 'send',
    destination: 'orders',
    startTime: clock.now,
    durationMs: 2,
  });
  profile.addMail({
    to: ['ada@example.test'],
    subject: 'Hi',
    html: '<p>Hi</p>',
    startTime: clock.now,
    durationMs: 3,
  });
  profile.addRender({ template: 'home', startTime: clock.now, durationMs: 4, keys: ['user'] });
  profile.addValidationFailure({ source: 'fastify', errors: [{ path: '/email', message: 'bad' }] });
  profile.addEvent({
    emitter: 'orders',
    event: 'created',
    listeners: 1,
    startTime: clock.now,
    durationMs: 1,
  });
  profile.addGraphqlOperation({
    type: 'query',
    name: 'Orders',
    startTime: clock.now,
    durationMs: 5,
  });
  profile.addGraphqlResolver({
    field: 'Order.customer',
    path: 'orders.0.customer',
    startTime: clock.now,
    durationMs: 1,
  });
  profile.addLlmCall({
    api: 'openai',
    provider: 'openai',
    operation: 'chat',
    model: 'gpt-4o',
    url: 'https://api.openai.com/v1/chat/completions',
    stream: true,
    inputTokens: 9,
    outputTokens: 3,
    startTime: clock.now,
    durationMs: 300,
    firstChunkMs: 40,
    request: { messages: [{ role: 'user', content: 'Hi' }] },
    answer: 'Hello',
    fingerprint: 'abc',
  });
  profile.addRealtimeEvent({
    direction: 'out',
    system: 'socket.io',
    event: 'reply',
    namespace: '/',
    rooms: ['lobby'],
    startTime: clock.now,
    durationMs: 1,
  });
  profile.addSerialization({
    serializer: 'JSON.stringify',
    shape: 'object of 1 key',
    bytes: 12,
    startTime: clock.now,
    durationMs: 0.1,
  });
  profile.addTranslation({ key: 'cart.empty', locale: 'fr', status: 'missing' });
  profile.record('flags', { flag: 'new-checkout', on: true });
  profile.addSpan({
    id: 'root',
    parentId: null,
    name: 'POST /orders',
    kind: 'server',
    category: 'request',
    startTime: clock.now,
    durationMs: 10,
    status: 'ok',
  });
  clock.now += 10;
  profile.setResponse({ status: 201, headers: { 'content-type': 'application/json' } });
  profile.end();
  await recorder.flush();
  const stored = await storage.read(profile.token);
  if (stored === undefined) throw new Error('The profile was not written');
  return stored;
}

describe('the JSON schema of the profile', () => {
  it('is up to date with the types (npm run schema writes it)', async () => {
    const { profileSchema } = (await import(SCRIPT)) as { profileSchema: () => string };
    expect(await readFile(SCHEMA, 'utf8')).toBe(profileSchema());
  }, 60_000);

  it('validates the profiles the recorder writes', async () => {
    const schema = JSON.parse(await readFile(SCHEMA, 'utf8')) as object;
    const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
    const profile = await richProfile();
    expect(Object.keys(profile.collectors).length).toBeGreaterThan(20);
    const valid = validate(profile);
    expect(validate.errors ?? []).toEqual([]);
    expect(valid).toBe(true);
  });
});
