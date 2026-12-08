import type { Profile } from '@apiprofiler/core';
import { createTokenGenerator, emptyCounts, MemoryStorage } from '@apiprofiler/core';
import { beforeEach, describe, expect, it } from 'vitest';
import type { UiContext } from '../src/server/index.ts';
import { handleUiRequest, listQuery } from '../src/server/index.ts';

const generate = createTokenGenerator();
let storage: MemoryStorage;

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    token: generate(),
    schemaVersion: 1,
    type: 'request',
    traceId: null,
    parentToken: null,
    startedAt: new Date().toISOString(),
    durationMs: 12,
    summary: { method: 'GET', url: '/orders', status: 200, counts: emptyCounts(), alerts: [] },
    app: { name: 'app', pid: 1, runtime: { name: 'node', version: 'v24' } },
    collectors: {},
    spans: [],
    alerts: [],
    ...overrides,
  };
}

async function get(subPath: string, method = 'GET'): Promise<Response | undefined> {
  const request = new Request(`http://localhost/_profiler${subPath}`, { method });
  const context: UiContext = {
    storage,
    basePath: '/_profiler',
    subPath: subPath.split('?')[0] ?? '/',
    ide: 'vscode',
  };
  return handleUiRequest(request, context);
}

beforeEach(() => {
  storage = new MemoryStorage();
});

describe('handleUiRequest', () => {
  it('serves the page of the list and of a profile, under a strict CSP', async () => {
    for (const path of ['/', `/${generate()}`]) {
      const response = await get(path);
      expect(response?.status).toBe(200);
      expect(response?.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(response?.headers.get('content-security-policy')).toContain("script-src 'self'");
      expect(response?.headers.get('content-security-policy')).not.toContain('unsafe-inline');
      const html = await response?.text();
      expect(html).toContain(
        '<script type="module" src="/_profiler/assets/client/main.js"></script>',
      );
      expect(html).toContain('<meta name="apiprofiler-ide" content="vscode">');
    }
  });

  it("serves an e-mail's HTML under a CSP of its own: no script, nothing fetched", async () => {
    const mail = { to: [], cc: [], bcc: [], attachments: [], start: 1, durationMs: 1 };
    const written = profile({
      collectors: {
        mails: { mails: [{ ...mail, html: '<p style="color: red">Hi</p>' }, mail] },
      },
    });
    await storage.write(written);
    const response = await get(`/api/profiles/${written.token}/mails/0`);
    expect(response?.status).toBe(200);
    expect(await response?.text()).toBe('<p style="color: red">Hi</p>');
    const policy = response?.headers.get('content-security-policy') ?? '';
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain('sandbox');
    expect(policy).not.toContain('script-src');
    expect((await get(`/api/profiles/${written.token}/mails/1`))?.status).toBe(404);
    expect((await get(`/api/profiles/${written.token}/mails/2`))?.status).toBe(404);
  });

  it('tells the page whether queries can be explained', async () => {
    expect(await (await get('/'))?.text()).not.toContain('apiprofiler-actions');
    const request = new Request('http://localhost/_profiler/');
    const page = await handleUiRequest(request, {
      storage,
      basePath: '/_profiler',
      subPath: '/',
      ide: 'vscode',
      mcpActions: { explain: () => undefined },
    });
    expect(await page?.text()).toContain('<meta name="apiprofiler-actions" content="explain">');
  });

  it('redirects /latest to the newest profile, or to the list', async () => {
    expect((await get('/latest'))?.headers.get('location')).toBe('/_profiler/');
    await storage.write(profile());
    const newest = profile();
    await storage.write(newest);
    expect((await get('/latest'))?.headers.get('location')).toBe(`/_profiler/${newest.token}`);
  });

  it('compares two profiles, and serves the page of the comparison', async () => {
    const before = profile({
      durationMs: 40,
      summary: {
        method: 'GET',
        url: '/orders',
        status: 200,
        counts: { ...emptyCounts(), queries: 6 },
        alerts: ['n+1'],
      },
      collectors: {
        db: {
          queries: Array.from({ length: 6 }, (_, index) => ({
            id: index + 1,
            system: 'postgresql',
            statement: 'SELECT * FROM items WHERE order_id = $1',
            normalized: 'SELECT * FROM items WHERE order_id = $1',
            start: index,
            durationMs: 1,
          })),
        },
      },
    });
    const after = profile({
      durationMs: 10,
      summary: {
        method: 'GET',
        url: '/orders',
        status: 200,
        counts: { ...emptyCounts(), queries: 1 },
        alerts: [],
      },
    });
    await storage.write(before);
    await storage.write(after);
    const response = await get(`/api/compare?base=${before.token}&head=${after.token}`);
    expect(response?.status).toBe(200);
    expect(await response?.json()).toMatchObject({
      base: { token: before.token, durationMs: 40 },
      head: { token: after.token, durationMs: 10 },
      durationMs: { base: 40, head: 10, change: -30 },
      counts: { queries: { base: 6, head: 1 } },
      queriesRemoved: [{ query: 'SELECT * FROM items WHERE order_id = $1', count: 6 }],
      alertsRemoved: ['n+1'],
    });
    expect((await get(`/api/compare?base=${before.token}&head=nope`))?.status).toBe(400);
    expect((await get(`/api/compare?base=${before.token}&head=${generate()}`))?.status).toBe(404);
    expect((await get('/compare?head=x'))?.headers.get('content-type')).toBe(
      'text/html; charset=utf-8',
    );
  });

  it('gives a profile as a file to download', async () => {
    const written = profile();
    await storage.write(written);
    const response = await get(`/api/profiles/${written.token}/export`);
    expect(response?.headers.get('content-disposition')).toBe(
      `attachment; filename="apiprofiler-${written.token}.json"`,
    );
    expect(JSON.parse((await response?.text()) ?? '')).toEqual(written);
    expect((await get(`/api/profiles/${generate()}/export`))?.status).toBe(404);
  });

  it('lists and reads profiles', async () => {
    const parent = profile();
    const child = profile({
      parentToken: parent.token,
      summary: { ...parent.summary, url: '/child', status: 500 },
    });
    await storage.write(parent);
    await storage.write(child);

    const list = (await (await get('/api/profiles?status=5xx'))?.json()) as { token: string }[];
    expect(list.map((header) => header.token)).toEqual([child.token]);
    expect(await (await get(`/api/profiles/${parent.token}`))?.json()).toEqual(parent);
    const children = (await (await get(`/api/profiles/${parent.token}/children`))?.json()) as {
      token: string;
    }[];
    expect(children.map((header) => header.token)).toEqual([child.token]);
    const summary = (await (await get(`/api/profiles/${child.token}/summary`))?.json()) as Record<
      string,
      unknown
    >;
    expect(summary['token']).toBe(child.token);
    expect(summary['collectors']).toBeUndefined();
  });

  it('searches the URL or the start of a token', async () => {
    const orders = profile();
    const other = profile({ summary: { ...orders.summary, url: '/users' } });
    await storage.write(orders);
    await storage.write(other);
    const byUrl = (await (await get('/api/profiles?q=USERS'))?.json()) as { token: string }[];
    expect(byUrl.map((header) => header.token)).toEqual([other.token]);
    const byToken = (await (await get(`/api/profiles?q=${orders.token.slice(0, 12)}`))?.json()) as {
      token: string;
    }[];
    expect(byToken.map((header) => header.token)).toContain(orders.token);
  });

  it('says when a recent profile is still being written', async () => {
    const recent = await get(`/api/profiles/${generate()}`);
    expect(recent?.status).toBe(404);
    expect(await recent?.json()).toEqual({
      error: 'This profile is being written.',
      pending: true,
    });
    const old = await get('/api/profiles/00000000000000');
    expect(await old?.json()).toEqual({ error: 'Profile not found.', pending: false });
  });

  it('serves its own static files only', async () => {
    const css = await get('/assets/app.css');
    expect(css?.status).toBe(200);
    expect(css?.headers.get('content-type')).toBe('text/css; charset=utf-8');
    const script = await get('/assets/client/main.js');
    expect(script?.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    for (const path of [
      '/assets/../package.json',
      '/assets/client/../../package.json',
      '/assets/client/main.js.map',
      '/assets/nope.css',
    ]) {
      expect((await get(path))?.status).toBe(404);
    }
  });

  it('leaves other paths and methods to the next handler', async () => {
    expect(await get('/mcp')).toBeUndefined();
    expect(await get('/api/unknown')).toBeUndefined();
    expect(await get('/', 'POST')).toBeUndefined();
  });
});

describe('listQuery', () => {
  it('reads the filters of the list', () => {
    expect(
      listQuery(
        new URLSearchParams(
          'type=job&method=post&url=%20orders%20&status=4xx&minDurationMs=10&alert=n%2B1&limit=20',
        ),
      ),
    ).toEqual({
      type: 'job',
      method: 'post',
      urlContains: 'orders',
      minStatus: 400,
      maxStatus: 499,
      minDurationMs: 10,
      hasAlert: 'n+1',
      limit: 20,
    });
    expect(listQuery(new URLSearchParams('status=404&alert=any'))).toEqual({
      status: 404,
      hasAlert: true,
    });
  });

  it('ignores values it does not know', () => {
    expect(
      listQuery(new URLSearchParams('type=nope&alert=nope&before=../x&minDurationMs=abc')),
    ).toEqual({});
  });
});
