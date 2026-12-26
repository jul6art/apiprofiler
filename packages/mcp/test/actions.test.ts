import type { IncomingHttpHeaders, Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Profile } from '@apiprofiler/core';
import { createTokenGenerator, emptyCounts, MemoryStorage, REDACTED } from '@apiprofiler/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { explainQuery, replayRequest } from '../src/actions.ts';
import { mcpFetchHandler } from '../src/server.ts';
import { seededStorage } from './fixtures.ts';

const generate = createTokenGenerator();
const replayToken = generate();
let server: Server;
let host: string;
let port: number;
let received: {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}[];

beforeAll(async () => {
  received = [];
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += String(chunk);
    });
    request.on('end', () => {
      received.push({ method: request.method, url: request.url, headers: request.headers, body });
      response.setHeader('x-debug-token', replayToken);
      response.statusCode = 201;
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  host = `localhost:${port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function recorded(request: Record<string, unknown>): Profile {
  return {
    token: generate(),
    schemaVersion: 1,
    type: 'request',
    traceId: null,
    parentToken: null,
    startedAt: new Date().toISOString(),
    durationMs: 5,
    summary: { method: 'POST', url: '/orders', status: 201, counts: emptyCounts(), alerts: [] },
    app: { name: 'shop', pid: 1, runtime: { name: 'node', version: 'v24' } },
    collectors: {
      request: {
        method: 'POST',
        url: '/orders?draft=1',
        path: '/orders',
        query: {},
        cookies: ['sid'],
        port,
        ...request,
      },
    },
    spans: [],
    alerts: [],
  };
}

describe('replay_request', () => {
  it('sends the request again without its credentials, and gives the new profile', async () => {
    const storage = new MemoryStorage();
    const profile = recorded({
      headers: {
        host,
        'content-type': 'application/json',
        authorization: REDACTED,
        cookie: REDACTED,
        'x-tenant': 'acme',
        'x-api-key': REDACTED,
      },
      body: {
        contentType: 'application/json',
        size: 40,
        truncated: false,
        value: { item: 'book', password: REDACTED },
      },
    });
    await storage.write(profile);

    const answer = await replayRequest(storage, { replay: true }, { token: profile.token });
    expect(answer.isError).toBeUndefined();
    expect(answer.data).toMatchObject({ replayOf: profile.token, status: 201, token: replayToken });
    expect(answer.message).toContain(`Replayed POST /orders: 201`);
    expect(answer.message).toContain('Left out: authorization, cookie, x-api-key.');
    expect(answer.message).toContain('1 value was redacted in the recorded body');

    const [sent] = received.slice(-1);
    expect(sent).toMatchObject({ method: 'POST', url: '/orders?draft=1' });
    expect(sent?.headers['x-tenant']).toBe('acme');
    expect(sent?.headers['authorization']).toBeUndefined();
    expect(sent?.headers['cookie']).toBeUndefined();
    expect(JSON.parse(sent?.body ?? '')).toEqual({ item: 'book', password: REDACTED });
  });

  it('asks the application for the CPU profile of the replay only when told to', async () => {
    const storage = new MemoryStorage();
    // A request that asked for its CPU profile: the header is not sent again by itself.
    const profile = recorded({ headers: { host, 'x-apiprofiler-cpu': '1' } });
    await storage.write(profile);
    await replayRequest(storage, { replay: true }, { token: profile.token });
    expect(received.at(-1)?.headers['x-apiprofiler-cpu']).toBeUndefined();
    const answer = await replayRequest(
      storage,
      { replay: true },
      { token: profile.token, cpu: true },
    );
    expect(received.at(-1)?.headers['x-apiprofiler-cpu']).toBe('1');
    expect(answer.message).toContain('its CPU sampled');
    expect(answer.message).toContain('panel "cpu"');
  });

  it('only replays to a local host, and a body captured in full', async () => {
    const storage = new MemoryStorage();
    const remote = recorded({ headers: { host: 'api.example.com' } });
    const truncated = recorded({
      headers: { host },
      body: { contentType: 'text/plain', size: 100_000, truncated: true, text: 'a' },
    });
    await storage.write(remote);
    await storage.write(truncated);
    expect(await replayRequest(storage, { replay: true }, { token: remote.token })).toMatchObject({
      isError: true,
      message: expect.stringContaining('not local'),
    });
    expect(
      await replayRequest(storage, { replay: true }, { token: truncated.token }),
    ).toMatchObject({ isError: true, message: expect.stringContaining('not captured in full') });
  });
});

describe('where replay_request sends', () => {
  let other: Server;
  let otherPort: number;
  let reached = 0;

  beforeAll(async () => {
    other = createServer((_request, response) => {
      reached++;
      response.end('another service of this machine');
    });
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    otherPort = (other.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise((resolve) => other.close(resolve));
  });

  async function replay(request: Record<string, unknown>) {
    const storage = new MemoryStorage();
    const profile = recorded(request);
    await storage.write(profile);
    return replayRequest(storage, { replay: true }, { token: profile.token });
  }

  it('goes to the port of the application, whatever port the Host header names', async () => {
    for (const forged of [`localhost:${otherPort}`, `127.0.0.1:${otherPort}`, 'localhost']) {
      const before = received.length;
      const answer = await replay({ headers: { host: forged } });
      expect(answer.data).toMatchObject({ status: 201, token: replayToken });
      expect(received).toHaveLength(before + 1);
    }
    expect(reached).toBe(0);
  });

  it('refuses a profile that has no port of the application, or a URL that is not a path', async () => {
    const before = received.length;
    for (const request of [
      { headers: { host }, port: undefined },
      { headers: { host }, port: 0 },
      { headers: { host }, port: 70_000 },
      { headers: { host }, port: `${otherPort}` },
      { headers: { host }, url: `@127.0.0.1:${otherPort}/` },
      { headers: { host }, url: `${otherPort}/` },
    ])
      expect(await replay(request)).toMatchObject({
        isError: true,
        message: expect.stringContaining('send the request again'),
      });
    // A path that looks like another host stays a path.
    expect(await replay({ headers: { host }, url: `//127.0.0.1:${otherPort}/x` })).toMatchObject({
      data: { status: 201 },
    });
    expect(received).toHaveLength(before + 1);
    expect(reached).toBe(0);
  });
});

describe('explain_query', () => {
  it('asks the explainer for the plan of a recorded query', async () => {
    const { storage, tokens } = await seededStorage();
    const asked: unknown[] = [];
    const answer = await explainQuery(
      storage,
      async (query) => {
        asked.push(query);
        return 'Seq Scan on items';
      },
      { token: tokens.orders, queryId: 2 },
    );
    expect(asked).toEqual([
      {
        system: 'postgresql',
        statement: 'SELECT * FROM items WHERE order_id = $1',
        params: [2],
      },
    ]);
    expect(answer.data).toMatchObject({ queryId: 2, plan: 'Seq Scan on items' });
    expect(
      await explainQuery(storage, async () => 'plan', { token: tokens.orders, queryId: 99 }),
    ).toMatchObject({ isError: true });
  });
});

describe('the action tools', () => {
  it('are offered only when turned on', async () => {
    const { storage } = await seededStorage();
    const names = async (actions?: Parameters<typeof mcpFetchHandler>[2]): Promise<string[]> => {
      const handler = mcpFetchHandler(storage, undefined, actions);
      const client = new Client({ name: 'test', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL('http://localhost/_profiler/mcp'), {
          fetch: (input: string | URL | Request, init?: RequestInit) =>
            handler(new Request(input, init)),
        }),
      );
      const { tools } = await client.listTools();
      await client.close();
      return tools.map((tool) => tool.name);
    };
    expect(await names()).not.toContain('replay_request');
    const all = await names({ replay: true, explain: async () => 'plan' });
    expect(all).toEqual(expect.arrayContaining(['replay_request', 'explain_query']));
  });
});
