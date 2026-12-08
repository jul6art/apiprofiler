import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { getRuntime } from '@apiprofiler/node';
import { adapterSuite } from '@apiprofiler/test-suite';
import express from 'express';
import express4 from 'express4';
import { profiler } from '../src/index.ts';

type Express = typeof express;

function startWith(create: Express) {
  return async ({
    storage,
    port,
  }: {
    storage: import('@apiprofiler/core').MemoryStorage;
    port: number;
  }) => {
    const app = create();
    app.use(profiler({ storage, port }));
    app.use(create.json());
    app.get('/users/:id', function getUser(request, response) {
      console.log(`loading user ${request.params['id']}`);
      response.json({ id: request.params['id'] });
    });
    app.post('/users', function createUser(request, response) {
      response.json(request.body);
    });
    app.get('/error', function fail() {
      throw new Error('boom');
    });
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    return {
      url: `http://localhost:${(server.address() as AddressInfo).port}`,
      close: async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await getRuntime()?.stop();
      },
    };
  };
}

const routesFile = fileURLToPath(import.meta.url);

adapterSuite({ framework: 'express', routesFile, start: startWith(express) });
adapterSuite({
  framework: 'express',
  routesFile,
  start: startWith(express4 as unknown as Express),
});
