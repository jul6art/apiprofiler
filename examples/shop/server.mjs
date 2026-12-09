// A small shop on Express and Postgres (PGlite, in memory), with the problems a profiler is for:
// an N+1, a slow outgoing call, an error with a cause, a blocked event loop, a language model asked
// once per order; and a template, an e-mail. Run it with `npm run demo` at the root of the
// repository.

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { profiler } from '@apiprofiler/express';
import { defineCollector, dump, measure, watchEvents } from '@apiprofiler/node';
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
import i18next from 'i18next';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { createActor, createMachine } from 'xstate';

const db = await PGlite.create();
const socket = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
await socket.start();
// One connection: PGlite serves one at a time. The pool makes concurrent queries wait their turn.
const pool = new pg.Pool({
  max: 1,
  host: '127.0.0.1',
  port: Number(socket.getServerConn().split(':').pop()),
  user: 'postgres',
  database: 'postgres',
});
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

// The texts of the e-mails, in French with English as the fallback; one key is missing on purpose.
await i18next.init({
  lng: 'fr',
  fallbackLng: 'en',
  resources: {
    en: { translation: { subject: 'Your order #{{id}}', thanks: 'Thank you, {{name}}' } },
    fr: { translation: { subject: 'Votre commande n°{{id}}' } },
  },
});

// The life of an order, a state machine: the workflow panel shows its transitions.
const orderFlow = createMachine({
  id: 'order',
  initial: 'placed',
  states: {
    placed: { on: { CONFIRM: 'confirmed' } },
    confirmed: { on: { NOTIFY: 'notified' } },
    notified: { type: 'final' },
  },
});

// Nothing leaves the machine: the JSON transport builds the message and sends it nowhere.
const mailer = nodemailer.createTransport({ jsonTransport: true });

// A panel of the application's own: the feature flags a request reads, with an alert for a flag
// defined nowhere.
const FLAGS = { 'new-checkout': true, 'free-shipping': false };
let readFlag = (name) => FLAGS[name] ?? false;
const flags = defineCollector({
  title: 'Feature flags',
  icon: 'events',
  setup(api) {
    readFlag = (name) => {
      const on = FLAGS[name] ?? false;
      api.record({ flag: name, on, defined: name in FLAGS });
      return on;
    };
  },
  panel: [
    {
      type: 'table',
      columns: [
        { key: 'flag', label: 'Flag', format: 'code' },
        { key: 'on', label: 'On' },
        { key: 'defined', label: 'Defined' },
      ],
    },
  ],
  summarize: (entries) => ({ count: entries.length, label: 'flags' }),
  diagnose: (entries) =>
    entries
      .filter((entry) => !entry.defined)
      .map((entry) => ({
        code: 'undefined-flag',
        message: `The flag ${entry.flag} is read but defined nowhere: it is always off.`,
      })),
});

const app = express();
// The MCP action tools, off by default: replay_request and explain_query.
app.use(profiler({ mcp: { actions: true }, collectors: { flags } }));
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
<li><a href="/api/orders/3">/api/orders/3</a>: a dump, a measured section, and feature flags in a panel of the application's own</li>
<li><a href="/api/weather">/api/weather</a>: an outgoing call, profiled on both sides</li>
<li><a href="/api/fail">/api/fail</a>: an error with a cause</li>
<li><a href="/api/slow">/api/slow</a>: a blocked event loop; its CPU profile with Replay with CPU profile</li>
<li><a href="/api/graphql">/api/graphql</a>: a GraphQL query whose resolver runs once per order</li>
<li><a href="/orders/3/receipt">/orders/3/receipt</a>: a page rendered from a template</li>
<li><a href="/api/orders/3/confirm">/api/orders/3/confirm</a>: an e-mail, sent nowhere, its texts translated (one missing), and the order's state machine</li>
<li><a href="/api/summaries">/api/summaries</a>: a language model asked once per order</li>
<li><a href="/api/assistant">/api/assistant</a>: a streamed answer of a language model</li>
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
  // gift-wrap is defined nowhere: the flags panel says so.
  const extras = { freeShipping: readFlag('free-shipping'), giftWrap: readFlag('gift-wrap') };
  response.json({
    ...rows[0],
    computedTotal: total,
    newCheckout: readFlag('new-checkout'),
    extras,
  });
});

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
        (await pool.query('SELECT name, price FROM items WHERE order_id = $1', [order.id])).rows,
    },
  },
});
const schema = new GraphQLSchema({
  query: new GraphQLObjectType({
    name: 'Query',
    fields: {
      orders: {
        type: new GraphQLList(Order),
        resolve: async () => (await pool.query('SELECT * FROM orders ORDER BY id')).rows,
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
  const flow = createActor(orderFlow).start();
  flow.send({ type: 'CONFIRM' });
  const info = await mailer.sendMail({
    from: 'Shop demo <shop@example.test>',
    to: `${order.customer.replace(' ', '.')}@example.test`,
    subject: i18next.t('subject', { id: order.id }),
    text: `Thank you for your order #${order.id}. Total: ${order.total} EUR.`,
    html: `<div style="font-family: system-ui, sans-serif; max-width: 480px; margin: 24px auto">
  <h1 style="color: #3b5bfd; font-size: 22px">${i18next.t('thanks', { name: order.customer })}</h1>
  <p>${i18next.t('delivery.eta')}</p>
  <p>Your order <b>#${order.id}</b> is on its way.</p>
  <p style="padding: 12px; background: #f4f4f0; border-radius: 8px">Total: <b>${order.total} EUR</b></p>
</div>`,
    attachments: [{ filename: `invoice-${order.id}.txt`, content: `Order ${order.id}` }],
  });
  flow.send({ type: 'NOTIFY' });
  orders.emit('order.confirmed', order);
  response.json({ sent: info.messageId, state: flow.getSnapshot().value });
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

// A language model: MODEL_URL, an OpenAI-compatible API (Ollama's is http://localhost:11434/v1,
// with MODEL=llama3.2) or, without it, the stand-in below. Plain fetch: any SDK is seen the same.
async function ask(prompt, stream = false) {
  const base = process.env.MODEL_URL ?? `http://localhost:${port}/internal/model/v1`;
  const answer = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.MODEL_KEY ?? 'none'}`,
    },
    body: JSON.stringify({
      model: process.env.MODEL ?? 'demo-model',
      messages: [
        { role: 'system', content: 'You are the assistant of a small shop. Be brief.' },
        { role: 'user', content: prompt },
      ],
      ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
    }),
  });
  if (!stream) return (await answer.json()).choices[0].message.content;
  let text = '';
  for (const line of (await answer.text()).split('\n')) {
    if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
    text += JSON.parse(line.slice(6)).choices[0]?.delta?.content ?? '';
  }
  return text;
}

app.get('/api/summaries', async function summarizeOrders(_request, response) {
  const { rows } = await pool.query('SELECT id, customer, total FROM orders ORDER BY id LIMIT 6');
  const summaries = [];
  // One call per order: the profile says to send the list in one call.
  for (const order of rows)
    summaries.push(
      await ask(`Summarize order ${order.id} of ${order.customer}, ${order.total} EUR.`),
    );
  response.json(summaries);
});

app.get('/api/assistant', async function assistant(_request, response) {
  response.json({ answer: await ask('Which order should I ship first?', true) });
});

// The stand-in of a language model, answering as OpenAI's chat completions do, streamed or not.
app.post('/internal/model/v1/chat/completions', async function model(request, response) {
  const { messages, stream } = request.body;
  const words = `Order noted: ${messages.at(-1).content.slice(0, 40)}`.split(' ');
  const usage = { prompt_tokens: 28 + messages.length, completion_tokens: words.length };
  await new Promise((resolve) => setTimeout(resolve, 40));
  if (!stream) {
    response.json({
      model: 'demo-model-1',
      choices: [
        { message: { role: 'assistant', content: words.join(' ') }, finish_reason: 'stop' },
      ],
      usage,
    });
    return;
  }
  response.type('text/event-stream');
  for (const [index, word] of words.entries()) {
    const delta = { content: index === 0 ? word : ` ${word}` };
    response.write(`data: ${JSON.stringify({ model: 'demo-model-1', choices: [{ delta }] })}\n\n`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  const last = { model: 'demo-model-1', choices: [{ delta: {}, finish_reason: 'stop' }] };
  response.write(`data: ${JSON.stringify(last)}\n\n`);
  response.write(`data: ${JSON.stringify({ model: 'demo-model-1', choices: [], usage })}\n\n`);
  response.end('data: [DONE]\n\n');
});

app.get('/api/fail', async function failingHandler() {
  await pool.query('SELECT * FROM orders WHERE id = $1', [1]);
  throw new TypeError("Cannot read properties of undefined (reading 'total')", {
    cause: new Error('order 42 has no invoice'),
  });
});

app.get('/api/slow', function slowHandler(_request, response) {
  response.json(buildReport(120));
});

// CPU work of the application's own, for the CPU panel: a report that scores orders for 120 ms.
function buildReport(budgetMs) {
  const end = Date.now() + budgetMs;
  const rows = [];
  while (Date.now() < end) rows.push(scoreOrder(rows.length));
  return { scored: rows.length, best: rows.sort((a, b) => b.score - a.score).slice(0, 3) };
}

function scoreOrder(id) {
  const lines = Array.from({ length: 24 }, (_, index) => priceLine(id, index));
  return { id, score: lines.reduce((sum, price) => sum + price, 0), digest: checksum(lines) };
}

function priceLine(id, index) {
  return Math.round(Math.sqrt(id * 31 + index) * Math.log(index + 2) * 100) / 100;
}

function checksum(values) {
  return createHash('sha1').update(values.join(',')).digest('hex').slice(0, 8);
}

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  process.stderr.write(
    `Shop demo on http://localhost:${port}, profiler on http://localhost:${port}/_profiler\n`,
  );
});
