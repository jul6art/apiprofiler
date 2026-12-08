import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { ViewsCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { getRuntime } from '@apiprofiler/node';
import { adapterSuite } from '@apiprofiler/test-suite';
import { serve } from '@hono/node-server';
import { zValidator } from '@hono/zod-validator';
import type { Context } from 'hono';
import { Hono } from 'hono';
import type { Child } from 'hono/jsx';
import { jsx } from 'hono/jsx';
import { jsxRenderer } from 'hono/jsx-renderer';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { profileOf, profiler } from '../src/index.ts';

function page({ title }: { title: string }) {
  return jsx('h1', {}, title);
}

/** `c.render` with a JSX element: typed for strings unless an application declares its renderer. */
function render(context: Context, ...args: unknown[]): Response | Promise<Response> {
  return (context.render as (...all: unknown[]) => Response | Promise<Response>)(...args);
}

adapterSuite({
  framework: 'hono',
  routesFile: fileURLToPath(import.meta.url),
  routeTable: false,
  validation: true,
  views: true,
  async start({ storage, port }: { storage: MemoryStorage; port: number }) {
    const app = new Hono();
    app.use(profiler({ storage, port }));
    app.get('/users/:id', function getUser(context) {
      const id = context.req.param('id');
      console.log(`loading user ${id}`);
      return context.json({ id });
    });
    app.post('/users', async function createUser(context) {
      return context.json(await context.req.json());
    });
    app.get('/error', function fail() {
      throw new Error('boom');
    });
    app.post(
      '/signup',
      zValidator('json', z.object({ email: z.email() })),
      function signup(context) {
        return context.json(context.req.valid('json'));
      },
    );
    app.get('/page', function view(context) {
      return render(context, jsx(page, { title: 'Hello' }));
    });
    const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
      const started = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () =>
        resolve(started),
      );
    });
    return {
      url: `http://localhost:${(server.address() as AddressInfo).port}`,
      inject: async (path: string) => app.request(path),
      close: async () => {
        await new Promise((resolve) => server.close(resolve));
        await getRuntime()?.stop();
      },
    };
  },
});

describe('hono views', () => {
  const storage = new MemoryStorage();
  afterAll(async () => {
    await getRuntime()?.stop();
  });

  it("records the component jsxRenderer renders, with its props and the layout's", async () => {
    function Card({ name }: { name: string; id: number }) {
      return jsx('p', {}, name);
    }
    const app = new Hono();
    app.use(profiler({ storage, port: 0 }));
    app.use(
      jsxRenderer(({ children, title }: { children?: Child; title?: string }) =>
        jsx('html', {}, jsx('title', {}, title), jsx('body', {}, children)),
      ),
    );
    app.get('/card', (context) =>
      render(context, jsx(Card, { name: 'Ada', id: 7 }), { title: 'Card' }),
    );
    app.get('/broken', (context) => {
      function Broken(): never {
        throw new Error('no data');
      }
      return render(context, jsx(Broken, {}));
    });
    const response = await app.request('/card');
    expect(await response.text()).toContain('<p>Ada</p>');
    const views = (await profileOf(response, { storage })).collectors['views'] as ViewsCollector;
    expect(views.renders).toMatchObject([{ template: 'Card', keys: ['name', 'id', 'title'] }]);

    const broken = await app.request('/broken');
    expect(broken.status).toBe(500);
    const failed = (await profileOf(broken, { storage })).collectors['views'] as ViewsCollector;
    expect(failed.renders).toMatchObject([{ template: 'Broken', error: 'no data' }]);
  });
});
