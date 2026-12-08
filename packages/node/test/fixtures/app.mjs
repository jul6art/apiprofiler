// An application run under the preload by preload.test.ts: `node --import <register> app.mjs <scenario>`.
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { getRuntime } from '@apiprofiler/node';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { SpanKind, trace } from '@opentelemetry/api';
import bunyan from 'bunyan';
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

// A Redis server of a few lines: every command gets +OK.
const fakeRedis = createTcpServer((socket) => {
  socket.on('data', (chunk) => {
    const commands = String(chunk)
      .split('\r\n')
      .filter((line) => /^\*\d+$/.test(line)).length;
    socket.write('+OK\r\n'.repeat(commands));
  });
});
await new Promise((resolve) => fakeRedis.listen(0, '127.0.0.1', resolve));
const redis = new Redis({
  host: '127.0.0.1',
  port: fakeRedis.address().port,
  enableReadyCheck: false,
  lazyConnect: true,
  disableClientInfo: true,
});
const mailer = nodemailer.createTransport({ jsonTransport: true });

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
      '/proxy',
      '/fail',
      '/logs',
      '/express/hello',
      '/cache',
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
await client.end();
await database.stop();
app.close();
upstream.close();
