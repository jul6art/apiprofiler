import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { MemoryStorage } from '@apiprofiler/core';
import { getRuntime } from '@apiprofiler/node';
import { adapterSuite } from '@apiprofiler/test-suite';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { profiler } from '../src/index.ts';

adapterSuite({
  framework: 'hono',
  routesFile: fileURLToPath(import.meta.url),
  routeTable: false,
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
