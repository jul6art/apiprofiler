// A small shop on Express and Postgres (PGlite, in memory), with the problems a profiler is for:
// an N+1, a slow outgoing call, an error with a cause, a blocked event loop; and a template, an
// e-mail. Run it with `npm run demo` at the root of the repository.

import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { profiler } from '@apiprofiler/express';
import { dump, measure, watchEvents } from '@apiprofiler/node';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import express from 'express';
import {
  GraphQLFloat,
  GraphQLInt,
  GraphQLList,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  graphql,
} from 'graphql';
import nodemailer from 'nodemailer';
import pg from 'pg';

const db = await PGlite.create();
const socket = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
await socket.start();
const pool = new pg.Client({
  host: '127.0.0.1',
  port: Number(socket.getServerConn().split(':').pop()),
  user: 'postgres',
  database: 'postgres',
});
await pool.connect();
await pool.query('CREATE TABLE orders (id serial primary key, customer text, total numeric)');
await pool.query(
  'CREATE TABLE items (id serial primary key, order_id int, name text, price numeric)',
);
for (let order = 1; order <= 8; order++) {
  await pool.query('INSERT INTO orders (customer, total) VALUES ($1, $2)', [
    `customer ${order}`,
    order * 10,
  ]);
  for (let item = 1; item <= 3; item++)
    await pool.query('INSERT INTO items (order_id, name, price) VALUES ($1, $2, $3)', [
      order,
      `item ${item}`,
      item * 3,
    ]);
}

// The application's events, in the Events panel: watchEvents() where the emitter is created.
const orders = new EventEmitter();
watchEvents(orders, { name: 'orders' });
orders.on('order.confirmed', (order) => console.log(`order ${order.id} confirmed`));

// Nothing leaves the machine: the JSON transport builds the message and sends it nowhere.
const mailer = nodemailer.createTransport({ jsonTransport: true });

const app = express();
app.use(profiler());
app.use(express.json());

// A template engine of a few lines: `{{name}}` writes a value of the data, escaped.
app.engine('html', (file, data, callback) => {
  readFile(file, 'utf8').then(
    (template) =>
      callback(
        null,
        template.replaceAll(/\{\{(\w+)\}\}/g, (_, key) =>
          String(data[key] ?? '').replace(
            /[&<>"']/g,
            (character) => `&#${character.charCodeAt(0)};`,
          ),
        ),
      ),
    callback,
  );
});
app.set('views', fileURLToPath(new URL('views', import.meta.url)));
app.set('view engine', 'html');

app.get('/', function home(_request, response) {
  response.type('html').send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Shop demo</title></head>
<body>
<h1>Shop demo</h1>
<ul>
<li><a href="/api/orders">/api/orders</a>: an N+1</li>
<li><a href="/api/orders/3">/api/orders/3</a>: a dump and a measured section</li>
<li><a href="/api/weather">/api/weather</a>: an outgoing call, profiled on both sides</li>
<li><a href="/api/fail">/api/fail</a>: an error with a cause</li>
<li><a href="/api/slow">/api/slow</a>: a blocked event loop</li>
<li><a href="/api/graphql">/api/graphql</a>: a GraphQL query whose resolver runs once per order</li>
<li><a href="/orders/3/receipt">/orders/3/receipt</a>: a page rendered from a template</li>
<li><a href="/api/orders/3/confirm">/api/orders/3/confirm</a>: an e-mail, sent nowhere</li>
<li><a href="/_profiler">/_profiler</a>: the profiler</li>
</ul>
<button type="button" id="load">Load order 3 with fetch()</button>
<pre id="result"></pre>
<script>
document.getElementById('load').addEventListener('click', async () => {
  const response = await fetch('/api/orders/3');
  document.getElementById('result').textContent = JSON.stringify(await response.json(), null, 2);
});
</script>
</body>
</html>`);
});

app.get('/api/orders', async function listOrders(_request, response) {
  const { rows: orders } = await pool.query('SELECT * FROM orders ORDER BY id');
  for (const order of orders) {
    order.items = (await pool.query('SELECT * FROM items WHERE order_id = $1', [order.id])).rows;
  }
  console.log(`listed ${orders.length} orders`);
  response.json(orders);
});

app.get('/api/orders/:id', async function showOrder(request, response) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [request.params.id]);
  const total = await measure('compute totals', async () => {
    const { rows: items } = await pool.query('SELECT price FROM items WHERE order_id = $1', [
      request.params.id,
    ]);
    return items.reduce((sum, item) => sum + Number(item.price), 0);
  });
  dump({ order: rows[0], total, customer: { name: 'Ada', password: 'hunter2' } }, 'order');
  response.json({ ...rows[0], computedTotal: total });
});

// One client runs one query at a time: resolvers that run together wait their turn.
let queue = Promise.resolve();
const serial = (text, values) => {
  const run = queue.then(() => pool.query(text, values));
  queue = run.catch(() => {});
  return run;
};

// GraphQL: each order's items come from a resolver of their own, one query per order.
const Item = new GraphQLObjectType({
  name: 'Item',
  fields: { name: { type: GraphQLString }, price: { type: GraphQLFloat } },
});
const Order = new GraphQLObjectType({
  name: 'Order',
  fields: {
    id: { type: GraphQLInt },
    customer: { type: GraphQLString },
    items: {
      type: new GraphQLList(Item),
      resolve: async (order) =>
        (await serial('SELECT name, price FROM items WHERE order_id = $1', [order.id])).rows,
    },
  },
});
const schema = new GraphQLSchema({
  query: new GraphQLObjectType({
    name: 'Query',
    fields: {
      orders: {
        type: new GraphQLList(Order),
        resolve: async () => (await serial('SELECT * FROM orders ORDER BY id')).rows,
      },
    },
  }),
});

app.get('/api/graphql', async function graphqlEndpoint(request, response) {
  const source =
    typeof request.query.query === 'string'
      ? request.query.query
      : 'query Orders { orders { id customer items { name price } } }';
  response.json(await graphql({ schema, source }));
});

app.get('/orders/:id/receipt', async function receipt(request, response) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [request.params.id]);
  response.render('receipt', { id: rows[0].id, customer: rows[0].customer, total: rows[0].total });
});

app.get('/api/orders/:id/confirm', async function confirmOrder(request, response) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [request.params.id]);
  const order = rows[0];
  const info = await mailer.sendMail({
    from: 'Shop demo <shop@example.test>',
    to: `${order.customer.replace(' ', '.')}@example.test`,
    subject: `Your order #${order.id}`,
    text: `Thank you for your order #${order.id}. Total: ${order.total} EUR.`,
    html: `<div style="font-family: system-ui, sans-serif; max-width: 480px; margin: 24px auto">
  <h1 style="color: #3b5bfd; font-size: 22px">Thank you, ${order.customer}</h1>
  <p>Your order <b>#${order.id}</b> is on its way.</p>
  <p style="padding: 12px; background: #f4f4f0; border-radius: 8px">Total: <b>${order.total} EUR</b></p>
</div>`,
    attachments: [{ filename: `invoice-${order.id}.txt`, content: `Order ${order.id}` }],
  });
  orders.emit('order.confirmed', order);
  response.json({ sent: info.messageId });
});

app.post('/api/orders', async function createOrder(request, response) {
  const { rows } = await pool.query(
    'INSERT INTO orders (customer, total) VALUES ($1, $2) RETURNING *',
    [request.body.customer, request.body.total],
  );
  response.status(201).json(rows[0]);
});

app.get('/api/weather', async function weather(_request, response) {
  const upstream = await fetch(
    `http://localhost:${port}/internal/forecast?city=Brussels&apikey=s3cr3t`,
  );
  response.json({ forecast: await upstream.json() });
});

app.get('/internal/forecast', function forecast(_request, response) {
  console.warn('forecast service is in degraded mode');
  response.json({ city: 'Brussels', sky: 'cloudy', temperature: 7 });
});

app.get('/api/fail', async function failingHandler() {
  await pool.query('SELECT * FROM orders WHERE id = $1', [1]);
  throw new TypeError("Cannot read properties of undefined (reading 'total')", {
    cause: new Error('order 42 has no invoice'),
  });
});

app.get('/api/slow', function slowHandler(_request, response) {
  const end = Date.now() + 120;
  while (Date.now() < end) {}
  response.json({ done: true });
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  process.stderr.write(
    `Shop demo on http://localhost:${port}, profiler on http://localhost:${port}/_profiler\n`,
  );
});
