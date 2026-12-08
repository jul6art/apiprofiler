// An application run under the preload by preload.test.ts: `node --import <register> app.mjs <scenario>`.
import { createServer } from 'node:http';
import { getRuntime } from '@apiprofiler/node';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import bunyan from 'bunyan';
import express from 'express';
import pg from 'pg';
import pino from 'pino';
import winston from 'winston';

const scenario = process.argv[2];
// The loggers write to stderr: stdout carries the tokens the test reads.
const pinoLogger = pino(pino.destination(2));
const winstonLogger = winston.createLogger({
  transports: [new winston.transports.Stream({ stream: process.stderr })],
});
const bunyanLogger = bunyan.createLogger({ name: 'fixture', stream: process.stderr });
const db = await PGlite.create();
const database = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
await database.start();
const client = new pg.Client({
  host: '127.0.0.1',
  port: Number(database.getServerConn().split(':').pop()),
  user: 'postgres',
  database: 'postgres',
});
await client.connect();
await client.query('CREATE TABLE items (id int, order_id int, password text)');

const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

const upstream = createServer((_request, response) => {
  response.setHeader('content-type', 'application/json');
  response.end('{"up":true}');
});
const upstreamPort = await listen(upstream);

const expressApp = express();
expressApp.use(express.json());
expressApp.get('/express/hello', function hello(_request, response) {
  response.send('hello');
});

const app = createServer(async (request, response) => {
  if (request.url.startsWith('/express/')) {
    expressApp(request, response);
  } else if (request.url === '/orders') {
    for (let order = 1; order <= 5; order++) {
      await client.query('SELECT * FROM items WHERE order_id = $1', [order]);
    }
    await client.query('UPDATE items SET password = $1 WHERE id = $2', ['secret', 1]);
    response.end('orders');
  } else if (request.url === '/proxy') {
    const upstreamResponse = await fetch(`http://127.0.0.1:${upstreamPort}/data`);
    response.end(await upstreamResponse.text());
  } else if (request.url === '/fail') {
    await client.query('SELECT * FROM missing_table').catch(() => {});
    console.error('the query failed');
    response.statusCode = 500;
    response.end('fail');
  } else if (request.url === '/logs') {
    pinoLogger.warn({ orderId: 7 }, 'pino says the stock is low');
    winstonLogger.error('winston says the payment failed');
    bunyanLogger.info('bunyan says hello');
    response.end('logged');
  } else if (request.url === '/crash') {
    setImmediate(() => {
      throw new Error('crash in a callback');
    });
  } else {
    response.statusCode = 404;
    response.end();
  }
});
const port = await listen(app);

const tokens = {};
for (const path of scenario === 'crash'
  ? ['/orders', '/crash']
  : ['/orders', '/proxy', '/fail', '/logs', '/express/hello']) {
  const response = await fetch(`http://localhost:${port}${path}`).catch(() => undefined);
  tokens[path] = response?.headers.get('x-debug-token') ?? null;
  await response?.text();
}

await new Promise((resolve) => setTimeout(resolve, 100));
await getRuntime()?.recorder.flush();
process.stdout.write(JSON.stringify(tokens));
await client.end();
await database.stop();
app.close();
upstream.close();
