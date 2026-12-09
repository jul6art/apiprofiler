<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/node

Runtime and preload of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler
for JavaScript backends (Express, Fastify, NestJS, Hono), with a toolbar, a web UI and an MCP server.

- `@apiprofiler/node/register` is the preload that `apiprofiler dev` sets up
  (`node --import @apiprofiler/node/register app.js`). It starts the profiler and enables the
  OpenTelemetry instrumentations before the application loads its libraries: `http` and `undici`;
  pg, postgres.js, mysql2, mongodb, oracledb, better-sqlite3, libsql and `node:sqlite`, Knex,
  Prisma and Mongoose; ioredis, redis, memcached and cache-manager; amqplib, kafkajs and BullMQ;
  Socket.IO; nodemailer; passport; i18next; XState; GraphQL; Koa and `@koa/router`; cron, croner,
  node-cron and node-schedule (each run of a job, a `schedule` profile); pino, winston and bunyan. Calls to language models are read through `fetch`.
- Without the preload, an adapter still profiles requests, responses, logs and errors (reduced mode).
- `dump(value)`, `measure(name, fn)` and `record(panel, entry)` add data to the current profile;
  `watchEvents(emitter)` lists an emitter's events in the events panel.
- `profileOf(response)`, re-exported by each adapter, waits for the profile of a response in a test.

Options come from an optional `apiprofiler.config.ts` (or `.mts`, `.mjs`, `.js`, `.cjs`, `.json`) at the
root of the project, then from the adapter's call, which wins:

```ts
import { defineConfig } from '@apiprofiler/node';

export default defineConfig({ path: '/_profiler', ide: 'cursor', capture: { bodies: false } });
```

Setup, panels and options: the [apiprofiler README](https://github.com/jul6art/apiprofiler#readme).

To profile another framework with its routes, errors and the UI in the application: [writing an
adapter](https://github.com/jul6art/apiprofiler/blob/master/docs/adapters.md).
