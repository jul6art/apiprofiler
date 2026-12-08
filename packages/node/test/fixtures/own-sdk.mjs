// An application with its own OpenTelemetry SDK, run under the preload in attach mode by
// preload.test.ts: its exporter must keep its spans, and the profiler must see them too.
import { createRequire } from 'node:module';
import { getRuntime } from '@apiprofiler/node';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';

const exporter = new InMemorySpanExporter();
const registered = trace.setGlobalTracerProvider(
  new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
);
context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
registerInstrumentations({
  instrumentations: [new HttpInstrumentation(), new PgInstrumentation()],
});

// Required after the instrumentations, so that they patch them.
const require = createRequire(import.meta.url);
const { createServer } = require('node:http');
const pg = require('pg');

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

const app = createServer(async (_request, response) => {
  await client.query('SELECT 1 AS one');
  await client.query('SELECT 2 AS two');
  response.end('ok');
});
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
const response = await fetch(`http://localhost:${app.address().port}/orders`);
const token = response.headers.get('x-debug-token');
await response.text();

await new Promise((resolve) => setTimeout(resolve, 100));
await getRuntime()?.recorder.flush();
const names = exporter.getFinishedSpans().map((span) => span.name);
process.stdout.write(JSON.stringify({ registered, token, exported: names }));
await client.end();
await database.stop();
app.close();
