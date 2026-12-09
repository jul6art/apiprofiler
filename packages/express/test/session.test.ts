import type { AddressInfo } from 'node:net';
import type { RequestCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { getRuntime } from '@apiprofiler/node';
import express from 'express';
import session from 'express-session';
import { afterAll, describe, expect, it } from 'vitest';
import { profileOf, profiler } from '../src/index.ts';

const storage = new MemoryStorage();
const app = express();
app.use(profiler({ storage, port: 0 }));
app.use(session({ secret: 'a secret', resave: false, saveUninitialized: false }));
app.get('/cart', (request, response) => {
  const values = request.session as unknown as Record<string, unknown>;
  values['cart'] = ['book'];
  values['apiToken'] = 'tok-123';
  response.send('ok');
});
const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
  const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await getRuntime()?.stop();
});

describe('express-session', () => {
  it("shows the session's values in the request panel, never its id", async () => {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/cart`);
    await response.text();
    const profile = await profileOf(response, { storage });
    const { session: recorded } = profile.collectors['request'] as RequestCollector;
    expect(recorded?.keys).toEqual(['cart', 'apiToken']);
    expect(JSON.stringify(recorded?.data)).toContain('book');
    expect(JSON.stringify(recorded?.data)).not.toContain('tok-123');
    // connect.sid=s:<id>.<signature>
    const id = /connect\.sid=s%3A([^.]+)\./.exec(response.headers.get('set-cookie') ?? '')?.[1];
    expect(id).toBeDefined();
    expect(JSON.stringify(profile)).not.toContain(id);
  });
});
