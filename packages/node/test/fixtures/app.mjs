// An application run under the preload by preload.test.ts: `node --import <register> app.mjs <scenario>`.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer as createTcpServer } from 'node:net';
import { getRuntime } from '@apiprofiler/node';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { SpanKind, trace } from '@opentelemetry/api';
import bunyan from 'bunyan';
import { createCache } from 'cache-manager';
import express from 'express';
import {
  GraphQLInt,
  GraphQLList,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  graphql,
} from 'graphql';
import Redis from 'ioredis';
import knex from 'knex';
import Memcached from 'memcached';
import nodemailer from 'nodemailer';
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
await client.query('CREATE TABLE orders (id int)');
await client.query('INSERT INTO orders VALUES (1), (2), (3), (4)');

// A pg.Pool, on a database of its own: each query checks a client out (pg-pool.connect).
const poolDb = await PGlite.create();
const poolDatabase = new PGLiteSocketServer({ db: poolDb, port: 0, host: '127.0.0.1' });
await poolDatabase.start();
const pool = new pg.Pool({
  host: '127.0.0.1',
  port: Number(poolDatabase.getServerConn().split(':').pop()),
  user: 'postgres',
  database: 'postgres',
  max: 1,
});

// Knex over pg, on a database of its own: PGlite's socket server serves one connection at a time.
const knexDb = await PGlite.create();
const knexDatabase = new PGLiteSocketServer({ db: knexDb, port: 0, host: '127.0.0.1' });
await knexDatabase.start();
const orm = knex({
  client: 'pg',
  connection: {
    host: '127.0.0.1',
    port: Number(knexDatabase.getServerConn().split(':').pop()),
    user: 'postgres',
    database: 'postgres',
  },
  pool: { min: 0, max: 1 },
});
await orm.schema.createTable('orders', (table) => {
  table.integer('id');
  table.string('customer');
});

// A Redis server of a few lines: GET of a key named missing finds nothing, the rest gets +OK.
const fakeRedis = createTcpServer((socket) => {
  socket.on('data', (chunk) => {
    const lines = String(chunk).split('\r\n');
    let answer = '';
    for (let index = 0; index < lines.length; index++) {
      const count = /^\*(\d+)$/.exec(lines[index] ?? '');
      if (count === null) continue;
      const words = [];
      for (let word = 0; word < Number(count[1]); word++) words.push(lines[index + 2 + word * 2]);
      answer += words[0]?.toLowerCase() === 'get' && words[1] === 'missing' ? '$-1\r\n' : '+OK\r\n';
    }
    socket.write(answer);
  });
});
// A memcached server of a few lines: nothing is found, everything is stored.
const fakeMemcached = createTcpServer((socket) => {
  socket.on('data', (chunk) => {
    const text = String(chunk);
    socket.write(text.startsWith('get ') ? 'END\r\n' : 'STORED\r\n');
  });
});
await new Promise((resolve) => fakeMemcached.listen(0, '127.0.0.1', resolve));
await new Promise((resolve) => fakeRedis.listen(0, '127.0.0.1', resolve));
const redis = new Redis({
  host: '127.0.0.1',
  port: fakeRedis.address().port,
  enableReadyCheck: false,
  lazyConnect: true,
  disableClientInfo: true,
});
const mailer = nodemailer.createTransport({ jsonTransport: true });
const cache = createCache();
// memcached's instrumentation expects CommonJS: required, the module is instrumented; imported as
// an ES module above, the failing patch is caught and the import still works.
const require = createRequire(import.meta.url);
const MemcachedClient = require('memcached');
const memcached = new MemcachedClient(`127.0.0.1:${fakeMemcached.address().port}`, { retries: 0 });
if (MemcachedClient !== Memcached) throw new Error('memcached: two copies of the module');

// GraphQL.js 16, seen through OpenTelemetry's instrumentation: six orders, a customer resolver each.
const Order = new GraphQLObjectType({
  name: 'Order',
  fields: {
    id: { type: GraphQLInt },
    customer: {
      type: new GraphQLObjectType({ name: 'Customer', fields: { name: { type: GraphQLString } } }),
      resolve: async (order) => ({ name: `customer ${order.id}` }),
    },
  },
});
const schema = new GraphQLSchema({
  query: new GraphQLObjectType({
    name: 'Query',
    fields: {
      orders: {
        type: new GraphQLList(Order),
        args: { status: { type: GraphQLString } },
        resolve: () => [1, 2, 3, 4, 5, 6].map((id) => ({ id })),
      },
    },
  }),
});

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
  } else if (request.url === '/four-orders') {
    // Four orders, below the N+1 threshold: one lookup per row of the first query.
    const { rows } = await client.query('SELECT * FROM orders ORDER BY id');
    for (const order of rows) {
      await client.query('SELECT * FROM items WHERE order_id = $1', [order.id]);
    }
    response.end('four orders');
  } else if (request.url === '/proxy') {
    const upstreamResponse = await fetch(`http://127.0.0.1:${upstreamPort}/data`);
    response.end(await upstreamResponse.text());
  } else if (request.url === '/fail') {
    await client.query('SELECT * FROM missing_table').catch(() => {});
    console.error('the query failed');
    response.statusCode = 500;
    response.end('fail');
  } else if (request.url === '/cache') {
    await redis.set('user:7', 'Ada');
    await redis.get('user:7');
    await redis.get('missing');
    response.end('cached');
  } else if (request.url === '/pool') {
    await pool.query('SELECT 1 AS one');
    await pool.query('SELECT 2 AS two');
    response.end('ok');
  } else if (request.url === '/knex') {
    await orm('orders').where({ id: 2 }).select('customer');
    response.end('ok');
  } else if (request.url === '/cache-manager') {
    await cache.get('user:8');
    await cache.wrap('user:8', async () => 'Ada');
    await cache.get('user:8');
    response.end('cached');
  } else if (request.url === '/memcached') {
    await new Promise((resolve, reject) =>
      memcached.set('user:9', 'Ada', 60, (error) => (error ? reject(error) : resolve())),
    );
    await new Promise((resolve, reject) =>
      memcached.get('user:9', (error, value) => (error ? reject(error) : resolve(value))),
    );
    response.end('cached');
  } else if (request.url === '/mail') {
    await mailer.sendMail({
      from: 'Shop <shop@example.test>',
      to: 'ada@example.test',
      subject: 'Your order',
      html: '<p>Thank you</p>',
      attachments: [{ filename: 'invoice.pdf', content: 'pdf', contentType: 'application/pdf' }],
    });
    response.end('mailed');
  } else if (request.url === '/graphql') {
    const result = await graphql({
      schema,
      source: 'query Orders { orders(status: "paid") { id customer { name } } }',
    });
    response.end(JSON.stringify(result));
  } else if (request.url === '/publish') {
    // The span amqplib's instrumentation opens on a publish to the default exchange (no broker here).
    trace
      .getTracer('@opentelemetry/instrumentation-amqplib')
      .startSpan('publish <default>', {
        kind: SpanKind.PRODUCER,
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.destination': '',
          'messaging.rabbitmq.routing_key': 'orders',
        },
      })
      .end();
    response.end('published');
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
  : [
      '/orders',
      '/four-orders',
      '/proxy',
      '/fail',
      '/logs',
      '/express/hello',
      '/cache',
      '/cache-manager',
      '/knex',
      '/pool',
      '/memcached',
      '/mail',
      '/publish',
      '/graphql',
    ]) {
  const response = await fetch(`http://localhost:${port}${path}`).catch(() => undefined);
  tokens[path] = response?.headers.get('x-debug-token') ?? null;
  await response?.text();
}

await new Promise((resolve) => setTimeout(resolve, 100));
await getRuntime()?.recorder.flush();
process.stdout.write(JSON.stringify(tokens));
redis.disconnect();
fakeRedis.close();
memcached.end();
fakeMemcached.close();
await client.end();
await database.stop();
await orm.destroy();
await pool.end();
await poolDatabase.stop();
await knexDatabase.stop();
app.close();
upstream.close();
