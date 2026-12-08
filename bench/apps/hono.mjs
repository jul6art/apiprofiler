import { profiler } from '@apiprofiler/hono';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { orderById, orders, ready } from './orders.mjs';

const app = new Hono();
app.use(profiler());
app.get('/api/orders', function listOrders(context) {
  return context.json(orders);
});
app.get('/api/orders/:id', function showOrder(context) {
  return context.json(orderById(context.req.param('id')));
});
const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => ready('hono', port));
