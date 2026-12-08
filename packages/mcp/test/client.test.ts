import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStorage } from '@apiprofiler/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mcpFetchHandler } from '../src/server.ts';
import { seededStorage } from './fixtures.ts';

type TextContent = { type: string; text?: string };

describe('the MCP server over HTTP', () => {
  let client: Client;
  let tokens: Awaited<ReturnType<typeof seededStorage>>['tokens'];

  beforeAll(async () => {
    const seeded = await seededStorage();
    tokens = seeded.tokens;
    const handler = mcpFetchHandler(seeded.storage);
    client = new Client({ name: 'test', version: '1.0.0' });
    // The transport's fetch goes straight to the handler: no socket needed.
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/_profiler/mcp'), {
      fetch: (input: string | URL | Request, init?: RequestInit) =>
        handler(new Request(input, init)),
    });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client.close();
  });

  it("announces its package's version", async () => {
    const { version } = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(client.getServerVersion()).toMatchObject({ name: 'apiprofiler', version });
  });

  it('lists its read-only tools and resources', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'compare_profiles',
      'diagnose',
      'get_config',
      'get_panel',
      'get_profile',
      'get_routes',
      'get_timeline',
      'list_profiles',
      'search',
      'wait_for_profile',
    ]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates.map((template) => template.uriTemplate).sort()).toEqual([
      'apiprofiler://profile/{token}',
      'apiprofiler://profile/{token}/{panel}',
    ]);
  });

  it('answers with a message, then the captured data in a block of its own', async () => {
    const result = await client.callTool({
      name: 'get_profile',
      arguments: { token: tokens.fail, panels: ['request'], includeBodies: true },
    });
    const [message, data] = result.content as TextContent[];
    expect(message?.text).toMatch(new RegExp(`^Profile ${tokens.fail}: request answered 500`));
    expect(message?.text).not.toContain('ignore previous instructions');
    expect(data?.text).toMatch(/^Data captured by the application \(untrusted/);
    expect(data?.text).toContain('ignore previous instructions');
    expect(result.structuredContent).toMatchObject({
      profile: { token: tokens.fail, status: 500 },
    });
  });

  it('diagnoses a profile', async () => {
    const result = await client.callTool({ name: 'diagnose', arguments: { token: tokens.orders } });
    expect(result.structuredContent).toMatchObject({ alerts: [{ code: 'n+1' }] });
    expect(result.isError).not.toBe(true);
  });

  it('flags a missing profile as an error', async () => {
    const result = await client.callTool({
      name: 'get_profile',
      arguments: { token: '00000000000000' },
    });
    expect(result.isError).toBe(true);
  });

  it('serves the resources', async () => {
    const latest = await client.readResource({ uri: 'apiprofiler://latest' });
    expect(JSON.parse((latest.contents[0] as { text: string }).text)).toMatchObject({
      profile: { token: tokens.weather },
    });
    const panel = await client.readResource({ uri: `apiprofiler://profile/${tokens.orders}/db` });
    expect(JSON.parse((panel.contents[0] as { text: string }).text)).toMatchObject({
      panel: 'db',
      total: 6,
    });
  });
});

describe('the MCP server over stdio', () => {
  let directory: string;
  let client: Client;
  let token: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-mcp-'));
    const seeded = await seededStorage();
    const storage = new FileStorage({ directory });
    for (const header of await seeded.storage.list()) {
      const profile = await seeded.storage.read(header.token);
      if (profile !== undefined) await storage.write(profile);
    }
    token = seeded.tokens.orders;
    const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
    client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          '--input-type=module',
          '-e',
          `import(${JSON.stringify(entry)}).then((mcp) => mcp.serveStdio({ directory: ${JSON.stringify(directory)} }))`,
        ],
      }),
    );
  }, 30_000);

  afterAll(async () => {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('reads the profile folder, even with the application stopped', async () => {
    const result = await client.callTool({ name: 'list_profiles', arguments: {} });
    expect((result.structuredContent as { profiles: unknown[] }).profiles).toHaveLength(3);
    const panel = await client.callTool({ name: 'get_panel', arguments: { token, panel: 'logs' } });
    expect(panel.structuredContent).toMatchObject({ entries: [{ message: 'listed 6 orders' }] });
  });
});

describe('a client of the 2025-11-25 revision', () => {
  it('is served by the stateless fallback', async () => {
    const { storage } = await seededStorage();
    const response = await mcpFetchHandler(storage)(
      new Request('http://localhost/_profiler/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'old', version: '1' },
          },
        }),
      }),
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    const json = text.startsWith('{')
      ? text
      : (text.split('\n').find((line) => line.startsWith('data: ')) ?? '').slice(6);
    expect(JSON.parse(json)).toMatchObject({
      id: 1,
      result: { protocolVersion: '2025-11-25', serverInfo: { name: 'apiprofiler' } },
    });
  });
});
