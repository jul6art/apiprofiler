import profiler from '@apiprofiler/fastify';
import Fastify from 'fastify';
import { orderById, orders, ready } from './orders.mjs';

const app = Fastify();
await app.register(profiler);
app.get('/api/orders', async function listOrders() {
  return orders;
});
app.get('/api/orders/:id', async function showOrder(request) {
  return orderById(request.params.id);
});
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: '127.0.0.1' });
ready('fastify', port);
