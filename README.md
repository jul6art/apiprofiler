<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img src=".github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
  </picture>
</p>

<h1 align="center">apiprofiler</h1>

<p align="center">
  A per-request profiler for JavaScript backends — in the spirit of the Symfony WebProfiler.
</p>

<p align="center">
  <a href="https://github.com/jul6art/apiprofiler/actions/workflows/ci.yml"><img src="https://github.com/jul6art/apiprofiler/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a>
  <a href="https://opensource.org/licenses/MIT" target="_blank"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2022.15-3B5BFD" alt="Node.js 22.15 or later">
</p>

Every request, command or job produces one profile, identified by a token: request and response,
timeline, SQL, outgoing HTTP, logs, exceptions, configuration. Developers read it in a toolbar and a web
UI; coding agents read the same profiles through an MCP server.

<p align="center">
  <img src=".github/assets/demo.gif" alt="The demo in a browser: a page loads an order with fetch() and its toolbar lists the call; the list of profiles shows a request flagged n+1; its profile opens on the database panel, where the same query ran 8 times, then on its timeline.">
</p>

<p align="center"><sub>The demo (<code>npm run demo</code>): the toolbar of a page and the fetch() call it made, the list of profiles, a request with an N+1, its database panel, its timeline.</sub></p>

## Status

**1.2.0 on npm.** 1.2 adds SQL and outgoing calls under Bun and Deno, a SQLite storage, Oracle,
cron jobs' profiles, `apiprofiler open`, the session, a faster profiler with an absolute latency
budget, and the fixes of a round of testing in projects made by each framework's generator. At the
root of a project on Express, Fastify, NestJS, Hono or plain `node:http`:

```shell
npm init @apiprofiler
```

It installs the command line and the adapter and puts `apiprofiler dev --` in front of the `dev`
script, showing every change before writing it; `npm run dev` then starts the application under the
profiler. To see it at work first, run the demo:

```shell
git clone https://github.com/jul6art/apiprofiler.git && cd apiprofiler
npm ci
npm run demo
```

Then open <http://localhost:3000> and <http://localhost:3000/_profiler>: a small shop on Express
and an in-memory Postgres, with an N+1, an outgoing call, an error, a blocked event loop, a page
rendered from a template and an e-mail.

## What it does

- **Frameworks:** Express 4 and 5, Fastify 5, NestJS 10 to 12, Hono 4.8 and later, plus a generic mode
  for any server built on `node:http`; under the preload, Koa 2 and 3 get their route
  (`@koa/router`) and their middlewares in the timeline. CI runs the tests on each of these
  versions. Another framework: [writing an adapter](docs/adapters.md) takes a few hooks.
- **Collection:** automatic, through OpenTelemetry instrumentations and Node.js diagnostics channels —
  no database client to wrap, no middleware to write for each library.

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/database-dark.png">
    <img src=".github/assets/database.png" alt="The database panel of a request of the demo: 9 queries, one N+1 group, and the same SELECT * FROM items WHERE order_id = $1 run 8 times from line 178 of the demo's server, with a button to copy it with its values.">
  </picture>
- **Install:** one command, which detects the framework and shows every change before writing it:

  ```shell
  npm init @apiprofiler
  ```

- **API first:** every profiled response carries the token and the link to its profile, so `curl -i` is
  enough to find the profile of an API call:

  ```http
  HTTP/1.1 200 OK
  X-Debug-Token: mxejm76u4x7b9c
  X-Debug-Token-Link: http://localhost:3000/_profiler/mxejm76u4x7b9c
  Server-Timing: db;dur=4.12;desc="3 queries", llm;dur=812.40;desc="1 call", total;dur=820.03
  ```

  The `Server-Timing` header puts the time spent in the database, outgoing calls, the cache and
  language models in the network panel of the browser (`serverTiming: false` to leave it out).

- **Panels:** those of the Symfony WebProfiler, for JavaScript backends:
  - request and response (with the session of express-session or @fastify/session, its id never
    kept), timeline (with the middlewares, hooks, guards and interceptors of Express, Fastify and
    NestJS), exceptions, logs (console, pino, winston, bunyan);
  - CPU, for a request sent with the `X-Apiprofiler-Cpu: 1` header or replayed with Replay with
    CPU profile: V8 samples the process while it runs; the panel shows the time of your code, the
    libraries, Node and the garbage collector, the hot functions with their line, and a flame graph
    to zoom in, with a view of your code only;
  - database: PostgreSQL (pg and postgres.js), MySQL, MongoDB and Oracle drivers, SQLite
    (better-sqlite3, `node:sqlite`, and libsql for @libsql/client's local databases), with Knex,
    Prisma, TypeORM, Sequelize, Drizzle or Mongoose over them, each query listed once, and N+1
    (down to a loop of two, when a query runs once per row of an earlier one), duplicate and slow
    query detection;
  - outgoing HTTP, with an alert for an endpoint called once per item of a list and for the same
    GET sent twice; `dump()`, routing (the matched route and the whole table), security (the user,
    their roles, the passport strategies tried and the decision of each NestJS guard),
    configuration;
  - when the request has some: cache calls with their hits and misses, and an alert for a command
    run once per id where one MGET would do (ioredis, node-redis, memcached, cache-manager, which
    NestJS's cache module uses), messages sent (amqplib, kafkajs, BullMQ jobs), e-mails (nodemailer,
    with a preview of the HTML in a sandbox that runs no script and fetches nothing), inputs the
    framework refused (Fastify's schemas, NestJS pipes, Hono's validators), templates rendered
    (Express's `res.render`, NestJS's `@Render()`, `reply.view()` of `@fastify/view`, Hono's
    `c.render`), GraphQL operations and resolvers (GraphQL.js 14 to 17, with an alert for a resolver
    run once per item of a list);
  - migrations: the migrations of Prisma, Knex, Drizzle or TypeORM the database has not run yet
    (PostgreSQL, MySQL or SQLite, read through the application's pool or database), with an alert
    while there are some;
  - workflow: the transitions of the XState machines a request drives, the event and the states
    before and after;
  - translation: the i18next keys a request used, found, fallen back to another locale or missing,
    with an alert for the missing ones;
  - the serialization of the response: JSON.stringify, Fastify's response schemas
    (fast-json-stringify), NestJS's `ClassSerializerInterceptor`; the value, its size, the time,
    and an alert above 1 MB;
  - realtime: the Socket.IO events a request or a handler sends, with their rooms; each event
    received opens a profile of its own, with what its handler did;
  - notifications sent through a provider's API, among the outgoing calls: SMS (Twilio, Vonage,
    Plivo, Telnyx, Amazon SNS), chat (Slack, Discord, Telegram, Teams, Google Chat), push
    (Firebase, OneSignal, Expo, web push) and e-mail (Resend, SendGrid, Mailgun, Postmark, Brevo,
    Amazon SES);
  - calls to language models, seen through `fetch` whatever the SDK (openai, @anthropic-ai/sdk, the
    AI SDK, LangChain): OpenAI's chat completions and responses, Anthropic, Gemini, Mistral, Groq,
    OpenRouter, Ollama and any OpenAI-compatible server; the model, the tokens (cached and reasoning
    ones included), the time to the first chunk of a stream, the tools called, the prompt and the
    answer, masked; an alert for the same request sent twice, and for a model called once per item
    of a list;
  - events: the lifecycle of the request and, with `watchEvents(emitter)`, the application's own
    events.

  Every piece of code has its Copy button: queries with their values, the request as cURL, logs,
  stacks, and an error as Markdown for an agent.

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/profile-dark.png">
    <img src=".github/assets/profile.png" alt="The profile of one request of the demo in the apiprofiler UI: the band with its status, time, query, log, e-mail and memory, an alert for a missing translation, the timeline of its middlewares, handler and SQL query, and its fifteen panels: request and response, performance, exception, logs, database, HTTP client, e-mails, workflow, translation, serializer, events, debug, security, routing and configuration.">
  </picture>

  <sub>One request of the demo: fifteen panels, from its SQL to the e-mail it sent and the translation it missed.</sub>
- **Toolbar:** with an adapter, HTML pages get a bar at the bottom with the figures of their profile
  and the fetch and XHR calls they make, each linked to its own profile; a page reached through a
  redirect links to the redirect's profile. A frontend served by Vite gets the same bar, listing its
  calls to the API, with `@apiprofiler/vite`.

  <img src=".github/assets/toolbar.png" alt="The bottom of a page of the demo: the toolbar with the page's status, time and queries, and above it the list of the requests the page made with fetch(), here GET /api/orders/3 with its time and the link to its profile.">
- **Before and after:** the Compare button of a profile sets it against an earlier profile of the
  same route: duration, queries and outgoing calls added or gone, new exceptions and logs, alerts
  fixed or raised. The proof that a change of code did what it should.
- **Share a profile:** Download gives a profile as a JSON file, masked as it was written, to attach
  to a bug report; Open a file, on the list, shows one without its server, and
  `npx apiprofiler import <file.json>` puts it in `.apiprofiler/`, where the MCP server reads it.
- **The application stopped?** `npx apiprofiler open [<token>|latest]` serves the profiles of
  `.apiprofiler/`, the UI and the MCP server, on 127.0.0.1, and opens the UI in the browser.
- **Commands, jobs and schedules:** `npx apiprofiler run -- node scripts/migrate.js` profiles a
  script, a migration or a job as a whole, with its exit code. A job a BullMQ worker processes gets
  a profile of its own, linked to the request that queued it; RabbitMQ and Kafka consumers get a
  job profile per message too. Each run of a cron job (cron, which NestJS's schedule module uses,
  croner, node-cron, node-schedule) gets a `schedule` profile.
- **In tests:** `profileOf(response)` waits for the profile of a response, for assertions on its
  queries, alerts or errors. It reads responses of fetch, supertest, Fastify's `inject()` and Hono's
  `app.request()`, which are profiled without a server:

  ```js
  import { profileOf } from '@apiprofiler/express';

  const response = await request(app).get('/api/orders');
  const profile = await profileOf(response);
  expect(profile.summary.counts.queries).toBeLessThanOrEqual(2);
  expect(profile.alerts).toEqual([]);
  ```

  SQL queries and outgoing calls need the preload in the test runner too:
  `"test": "apiprofiler dev -- vitest run"` in `package.json`.
- **For coding agents:** an MCP server, over HTTP (`/_profiler/mcp`) and stdio (`npx apiprofiler mcp`),
  reads the same profiles — even when the application has stopped or just crashed. An agent changes
  the code, calls the API, reads the `X-Debug-Token` header, then asks for the profile
  (`get_profile`) and a deterministic diagnosis (`diagnose`); `wait_for_profile` and
  `compare_profiles` prove the effect of a change. Two action tools, off by default, come with the
  `mcp: { actions: true }` option (or `APIPROFILER_MCP_ACTIONS=1`): `replay_request` sends a
  recorded request again, without its cookies and authorization (with `cpu: true`, its CPU
  sampled), and `explain_query` asks for a query's plan without running it (PostgreSQL through
  the application's `pg` pool or postgres.js connection, MySQL through its `mysql2` pool, SQLite
  with EXPLAIN QUERY PLAN on its database); the database panel then has an Explain button too, and
  the request panel Replay buttons, which link to the new profile and to the comparison of the
  two.
- **Already on OpenTelemetry?** When the project depends on an OpenTelemetry SDK (or Sentry, built
  on one), the profiler joins the application's tracer provider instead of registering its own: the
  application's exporters keep every span. `APIPROFILER_OTEL=own|attach|off` overrides the choice.
- **Local only:** a development tool. Profiles stay in `.apiprofiler/` on your machine, secrets are
  masked before anything is written, and nothing is sent anywhere.
  Turning it on in production takes `APIPROFILER_ENABLED=1` and an access token, `APIPROFILER_TOKEN`,
  which the UI and the MCP server then require.
- **Storage:** two files a profile in `.apiprofiler/` (the last 500, a day at most), or one SQLite
  database, `.apiprofiler/profiles.db`, with `APIPROFILER_STORAGE=sqlite` (or
  `storage: { kind: 'sqlite' }`), through Node's own `node:sqlite`; the CLI and the MCP server read
  whichever the folder holds.

## Packages

| Package                                                | Role                                                                        | Status |
| ------------------------------------------------------ | --------------------------------------------------------------------------- | ------ |
| `@apiprofiler/core`                                    | Profile model, recorder, detections, masking, file and SQLite storage       | built  |
| `@apiprofiler/node`                                    | Preload: OpenTelemetry instrumentations, diagnostics channels, generic mode | built  |
| `@apiprofiler/express`, `/fastify`, `/nestjs`, `/hono` | Framework adapters, all passing one test suite                              | built  |
| `@apiprofiler/ui`                                      | Web UI, precompiled, served locally                                         | built  |
| `@apiprofiler/mcp`                                     | MCP server, over HTTP and stdio                                             | built  |
| `@apiprofiler/cli`                                     | The `apiprofiler` command: `init`, `dev`, `run`, `open`, `mcp`, `import`    | built  |
| `@apiprofiler/create`                                  | `npm init @apiprofiler`                                                     | built  |
| `@apiprofiler/vite`                                    | Toolbar for frontends served by Vite                                        | built  |

Under Bun and Deno, Hono, Express and Fastify are profiled (requests, logs, errors) by their
adapter alone. With the preload, `apiprofiler dev -- bun src/server.ts` (or `-- deno run -A …`),
which gives it to their own `--preload`: these runtimes have no module hooks, so the preload loads
the libraries it observes that the project depends on and patches them ahead of the application,
opens the profile of each `node:http` request, and records `fetch`'s calls itself. Tested there
with pg and `fetch`; under Bun, a query sent through a pool has no line (its AsyncLocalStorage does
not follow pg's callbacks).

**The profile is a documented format**: its JSON schema ships with `@apiprofiler/core`
(`@apiprofiler/core/profile.schema.json`), versioned with `schemaVersion`, for the tools that read
the `.apiprofiler/` folder.

**A panel of your own** fits in one file: where its entries come from, its panel described by
data (tables, key-values, code, JSON, a timeline), its figure in the toolbar, its alerts. The UI
draws it and the MCP server serves it, as any other panel:

```ts
import { defineCollector } from '@apiprofiler/node';

const flags = defineCollector<{ flag: string; on: boolean }>({
  title: 'Feature flags',
  setup(api) {
    // api.record(entry) now, or on each span, at the start or the end of each profile.
    featureFlags.on('read', (flag, on) => api.record({ flag, on }));
  },
  panel: [{ type: 'table', columns: [{ key: 'flag', format: 'code' }, { key: 'on' }] }],
  summarize: (entries) => ({ count: entries.length, label: 'flags' }),
  diagnose: (entries) =>
    entries.length > 20 ? [{ code: 'too-many', message: 'More than 20 flags read.' }] : [],
});

app.use(profiler({ collectors: { flags } }));
```

Options are optional: an `apiprofiler.config.ts` at the root of the project (or `.mjs`, `.json`…),
or the adapter's call, sets the path, the ignored requests, body capture, redaction, the editor of
the links, the allowed hosts and the rest; `collectors: { graphql: false }` turns a panel off, and
the preload then leaves its libraries alone.

## Requirements

- **Node.js 22.15 or later** (the floor set by `@fastify/otel`).
- **Bun 1.x and Deno 2.x** with Hono (through `Bun.serve` and `Deno.serve`), Express and Fastify:
  each request gets its profile, with what the adapter records (request and response, route,
  logs, errors), and the UI; with the preload (`apiprofiler dev -- bun …` or `-- deno run …`),
  SQL and outgoing calls too, tested with pg and `fetch` (see above). A CI job runs both.

## Performance

The budget: at most **0.5 ms added to a request, and 0.1 ms more for each SQL query or outgoing
call** it makes (the median, the full profiler under `apiprofiler dev`). `npm run bench` measures
it on the demo's requests, which take one to two milliseconds (the database is in memory): 0.3 to
0.4 ms added on a developer's machine, for budgets of 0.6 to 1.4 ms; on CI's slower, shared
runners, up to 0.8 ms for the order of two queries and 1.4 ms for the N+1 of nine, at the budget's
edge. `npm run bench -- --app fastify` (or `nestjs`, `hono`)
measures it on a small app of each other adapter, its data in memory: 0.1 to 0.3 ms. Most of it is
spent in the OpenTelemetry instrumentations; nothing is written to disk before the response is
sent. The CI runs the four and fails above twice the budget: its shared machines vary twice over
from one run to the next.

## How it compares

| Tool                                                                    | What you get                                                                       | What you set up                                                                                 |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **apiprofiler**                                                         | One profile per request, with panels specific to each framework, and an MCP server | One command; no instrumentation to write                                                        |
| Telescope ports for Node.js (Node Telescope, hono-telescope, NestLens…) | A stream of entries per type (requests, queries, logs…), Telescope-style           | A package tied to one to three frameworks; SQL sometimes instrumented by hand, client by client |
| Sentry `sentry local` (formerly Spotlight)                              | Errors, traces and logs, with an MCP server                                        | The Sentry SDK                                                                                  |
| Aspire standalone dashboard                                             | Traces, structured logs and metrics from any OTLP source, with an MCP server       | An OpenTelemetry SDK and exporter in the application                                            |

As documented on their public pages in December 2026.

**Not to be confused with `api-profiler`.** The `api-performance-profiler` project publishes the
`api-profiler` CLI and the `@api-profiler/express` and `@api-profiler/nestjs` packages: per-route latency
statistics and a VS Code extension, under the AGPL. This project is `apiprofiler`, without a hyphen, and
its packages are `@apiprofiler/*`.

## Contributing

Issues and pull requests are welcome — read the [contributing guide](.github/CONTRIBUTING.md) first; it
covers the quality gate and the house rules. Security problems go through
[private vulnerability reporting](.github/SECURITY.md), never through an issue. Participation is covered
by the [Code of Conduct](.github/CODE_OF_CONDUCT.md).

## License

MIT — see [LICENSE](LICENSE).
