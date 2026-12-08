import { readFile } from 'node:fs/promises';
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
    app.engine('html', renderHtml);
    app.set('views', fileURLToPath(new URL('views', import.meta.url)));
    app.set('view engine', 'html');
    app.get('/page', function page(_request, response) {
      response.render('page', { title: 'Hello' });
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

/** A template engine of one line: `{{name}}` reads the data. */
function renderHtml(
  file: string,
  data: object,
  callback: (error: unknown, html?: string) => void,
): void {
  readFile(file, 'utf8').then(
    (template) =>
      callback(
        null,
        template.replaceAll(/\{\{(\w+)\}\}/g, (_, key: string) =>
          String((data as Record<string, unknown>)[key]),
        ),
      ),
    callback,
  );
}

const routesFile = fileURLToPath(import.meta.url);

adapterSuite({ framework: 'express', routesFile, views: true, start: startWith(express) });
adapterSuite({
  framework: 'express',
  routesFile,
  views: true,
  start: startWith(express4 as unknown as Express),
});
