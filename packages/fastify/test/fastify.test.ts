import { fileURLToPath } from 'node:url';
import type { MemoryStorage } from '@apiprofiler/core';
import { getRuntime } from '@apiprofiler/node';
import { adapterSuite } from '@apiprofiler/test-suite';
import Fastify from 'fastify';
import profiler from '../src/index.ts';

adapterSuite({
  framework: 'fastify',
  routesFile: fileURLToPath(import.meta.url),
  async start({ storage, port }: { storage: MemoryStorage; port: number }) {
    const app = Fastify();
    await app.register(profiler, { storage, port });
    app.get('/users/:id', async function getUser(request) {
      const { id } = request.params as { id: string };
      console.log(`loading user ${id}`);
      return { id };
    });
    app.post('/users', async function createUser(request) {
      return request.body;
    });
    app.get('/error', async function fail() {
      throw new Error('boom');
    });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    return {
      url: address.replace('127.0.0.1', 'localhost'),
      close: async () => {
        await app.close();
        await getRuntime()?.stop();
      },
    };
  },
});
