// A request that queues a job with BullMQ, and the worker that processes it, in one process under
// the preload. Prints the request's token once the job is done. Needs a Redis server:
// APIPROFILER_TEST_REDIS=redis://127.0.0.1:6379.
import { createServer } from 'node:http';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';

const url = new URL(process.env.APIPROFILER_TEST_REDIS ?? 'redis://127.0.0.1:6379');
const connection = { host: url.hostname, port: Number(url.port || 6379) };
const name = `emails-${process.pid}`;

const queue = new Queue(name, { connection });
// Connected before the request: only the job's own command is in its profile.
const cache = new Redis({ ...connection, disableClientInfo: true });
await cache.ping();
let done;
const processed = new Promise((resolve) => {
  done = resolve;
});
const worker = new Worker(
  name,
  async (job) => {
    console.log(`sending to ${job.data.to}`);
    await cache.get(`mail:${job.data.to}`);
    return 'sent';
  },
  { connection },
);
worker.on('completed', () => done());
worker.on('failed', (_job, error) => done(error));

const server = createServer(async (_request, response) => {
  const job = await queue.add('welcome', { to: 'ada@example.com' });
  response.end(String(job.id));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const answer = await fetch(`http://localhost:${server.address().port}/enqueue`);
await answer.text();
const failure = await processed;
await worker.close();
await queue.obliterate({ force: true });
await queue.close();
cache.disconnect();
server.close();
if (failure !== undefined) throw failure;
console.log(JSON.stringify({ token: answer.headers.get('x-debug-token') }));
