import { fileURLToPath } from 'node:url';
import type { RequestCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { getRuntime } from '@apiprofiler/node';
import { adapterSuite } from '@apiprofiler/test-suite';
import fastifyCookie from '@fastify/cookie';
import fastifySession from '@fastify/session';
import fastifyView from '@fastify/view';
import { Eta } from 'eta';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import profiler, { profileOf } from '../src/index.ts';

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

describe('fastify serialization', () => {
  it('names the response schema and fast-json-stringify, when the route has one', async () => {
    const storage = new MemoryStorage();
    const app = Fastify();
    await app.register(profiler, { storage, port: 0 });
    app.get(
      '/orders',
      {
        schema: {
          response: {
            200: {
              type: 'array',
              items: { type: 'object', properties: { id: { type: 'number' } } },
            },
          },
        },
      },
      async () => [{ id: 1, secret: 'left out by the schema' }, { id: 2 }],
    );
    try {
      const response = await app.inject({ method: 'GET', url: '/orders' });
      expect(response.body).toBe('[{"id":1},{"id":2}]');
      const profile = await profileOf(response, { storage });
      expect(profile.collectors['serializer']).toMatchObject({
        serializations: [
          {
            serializer: 'fast-json-stringify',
            schema: 'response 200',
            shape: 'array of 2',
            bytes: 19,
          },
        ],
      });
    } finally {
      await app.close();
      await getRuntime()?.stop();
    }
  });
});

describe('fastify session', () => {
  it("shows the session's values in the request panel, never its id", async () => {
    const storage = new MemoryStorage();
    const app = Fastify();
    await app.register(profiler, { storage, port: 0 });
    await app.register(fastifyCookie);
    await app.register(fastifySession, {
      secret: 'a secret of at least thirty-two characters',
      cookie: { secure: false },
    });
    app.get('/cart', async (request) => {
      const values = request.session as unknown as { set(key: string, value: unknown): void };
      values.set('cart', ['book']);
      values.set('csrfToken', 'tok-123');
      return 'ok';
    });
    try {
      const response = await app.inject({ method: 'GET', url: '/cart' });
      const profile = await profileOf(response, { storage });
      const { session } = profile.collectors['request'] as RequestCollector;
      expect(session?.keys).toEqual(['cart', 'csrfToken']);
      expect(JSON.stringify(session?.data)).toContain('book');
      expect(JSON.stringify(session?.data)).not.toContain('tok-123');
      const id = /sessionId=([^;]+)/.exec(String(response.headers['set-cookie']))?.[1] ?? '';
      expect(id).not.toBe('');
      expect(JSON.stringify(profile)).not.toContain(decodeURIComponent(id).split('.')[0]);
    } finally {
      await app.close();
      await getRuntime()?.stop();
    }
  });
});
