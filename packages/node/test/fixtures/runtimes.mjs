// Hono (through fetch, as Bun.serve and Deno.serve call it), Express and Fastify, each answering
// one request through a real server, under whichever runtime runs this file: Bun, Deno or Node.
// Prints a line of JSON per framework.
import { MemoryStorage } from '@apiprofiler/core';
import { profiler as expressProfiler } from '@apiprofiler/express';
import fastifyProfiler from '@apiprofiler/fastify';
import { profiler as honoProfiler } from '@apiprofiler/hono';
import { getRuntime } from '@apiprofiler/node';
import express from 'express';
import Fastify from 'fastify';
import { Hono } from 'hono';

const runtime =
  globalThis.Bun !== undefined ? 'bun' : globalThis.Deno !== undefined ? 'deno' : 'node';

async function report(framework, storage, url) {
  const response = await fetch(url);
  await response.text();
  const token = response.headers.get('x-debug-token');
  let profile;
  for (let attempt = 0; attempt < 150 && profile === undefined; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    profile = token === null ? undefined : await storage.read(token);
  }
  console.log(
    JSON.stringify({
      runtime,
      framework,
      status: response.status,
      route: profile?.summary.route ?? null,
      port: profile?.collectors.request?.port === Number(new URL(url).port),
      logs: profile?.collectors.logs?.entries.map((entry) => entry.message) ?? null,
    }),
  );
  await getRuntime()?.stop();
}

{
  const storage = new MemoryStorage();
  const app = new Hono();
  app.use(honoProfiler({ storage }));
  app.get('/users/:id', (c) => {
    console.log(`hono ${c.req.param('id')}`);
    return c.json({ id: c.req.param('id') });
  });
  const serve =
    runtime === 'bun'
      ? () => {
          const server = globalThis.Bun.serve({ port: 0, fetch: app.fetch });
          return { port: server.port, close: () => server.stop() };
        }
      : runtime === 'deno'
        ? () => {
            const server = globalThis.Deno.serve({ port: 0, onListen: () => {} }, app.fetch);
            return { port: server.addr.port, close: () => server.shutdown() };
          }
        : undefined;
  if (serve !== undefined) {
    const server = serve();
    await report('hono', storage, `http://127.0.0.1:${server.port}/users/1`);
    await server.close();
  }
}

{
  const storage = new MemoryStorage();
  const app = express();
  app.use(expressProfiler({ storage }));
  app.get('/users/:id', (request, response) => {
    console.log(`express ${request.params.id}`);
    response.json({ id: request.params.id });
  });
  const server = await new Promise((resolve) => {
    const started = app.listen(0, '127.0.0.1', () => resolve(started));
  });
  await report('express', storage, `http://127.0.0.1:${server.address().port}/users/2`);
  await new Promise((resolve) => server.close(resolve));
}

{
  const storage = new MemoryStorage();
  const app = Fastify();
  await app.register(fastifyProfiler, { storage });
  app.get('/users/:id', async (request) => {
    console.log(`fastify ${request.params.id}`);
    return { id: request.params.id };
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  await report('fastify', storage, `http://127.0.0.1:${app.server.address().port}/users/3`);
  await app.close();
}
process.exit(0);
