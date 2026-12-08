import { fileURLToPath } from 'node:url';
import type { MemoryStorage } from '@apiprofiler/core';
import { getRuntime } from '@apiprofiler/node';
import { adapterSuite } from '@apiprofiler/test-suite';
import fastifyView from '@fastify/view';
import { Eta } from 'eta';
import Fastify from 'fastify';
import profiler from '../src/index.ts';

adapterSuite({
  framework: 'fastify',
  routesFile: fileURLToPath(import.meta.url),
  validation: true,
  views: true,
  async start({ storage, port }: { storage: MemoryStorage; port: number }) {
    const app = Fastify();
    await app.register(profiler, { storage, port });
    await app.register(fastifyView, {
      engine: { eta: new Eta() },
      root: fileURLToPath(new URL('views', import.meta.url)),
    });
    app.get('/page', async function page(_request, reply) {
      return reply.view('page', { title: 'Hello' });
    });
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
    app.post(
      '/signup',
      {
        schema: {
          body: {
            type: 'object',
            required: ['email'],
            properties: { email: { type: 'string', format: 'email' } },
          },
        },
      },
      async function signup(request) {
        return request.body;
      },
    );
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    return {
      url: address.replace('127.0.0.1', 'localhost'),
      inject: (url: string) => app.inject({ method: 'GET', url }),
      close: async () => {
        await app.close();
        await getRuntime()?.stop();
      },
    };
  },
});
