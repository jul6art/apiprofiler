<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/node

Runtime and preload of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler
for JavaScript backends (Express, Fastify, NestJS, Hono), with a toolbar, a web UI and an MCP server.

- `@apiprofiler/node/register` is the preload that `apiprofiler dev` sets up
  (`node --import @apiprofiler/node/register app.js`). It starts the profiler and enables the
  OpenTelemetry instrumentations of `http`, `undici`, `pg`, `mysql2` and `mongodb` before the
  application loads them.
- Without the preload, an adapter still profiles requests, responses, logs and errors (reduced mode).
- `dump(value)`, `measure(name, fn)` and `record(panel, entry)` add data to the current profile.

Options come from an optional `apiprofiler.config.ts` (or `.mts`, `.mjs`, `.js`, `.cjs`, `.json`) at the
root of the project, then from the adapter's call, which wins:

```ts
import { defineConfig } from '@apiprofiler/node';

export default defineConfig({ path: '/_profiler', ide: 'cursor', capture: { bodies: false } });
```

Work in progress: nothing is released yet.
