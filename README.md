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

## Status

**Work in progress: there is nothing to install yet.** The npm scope `@apiprofiler` is reserved for this
project, and the first release is being built. Star or watch the repository to follow it.

## What it will do

- **Frameworks:** Express 4 and 5, Fastify 5, NestJS 10 and 11, Hono 4, plus a generic mode for any
  server built on `node:http`.
- **Collection:** automatic, through OpenTelemetry instrumentations and Node.js diagnostics channels —
  no database client to wrap, no middleware to write for each library.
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
  ```

- **Panels:** request and response, timeline, exceptions, logs, outgoing HTTP, database (with N+1,
  duplicate and slow query detection), `dump()` and configuration first; routing, lifecycle, security,
  validation, views, cache, queues and e-mails next.
- **For coding agents:** an MCP server, over HTTP and stdio, reads the same profiles — even when the
  application has stopped or just crashed. An agent changes the code, calls the API, reads the
  `X-Debug-Token` header, then asks for the profile and a deterministic diagnosis.
- **Local only:** a development tool. Profiles stay in `.apiprofiler/` on your machine, secrets are
  masked before anything is written, and nothing is sent anywhere.

## Packages

| Package                                                | Role                                                                        | Status        |
| ------------------------------------------------------ | --------------------------------------------------------------------------- | ------------- |
| `@apiprofiler/core`                                    | Profile model, recorder, collectors, masking, file storage                  | in progress   |
| `@apiprofiler/node`                                    | Preload: OpenTelemetry instrumentations, diagnostics channels, generic mode | planned       |
| `@apiprofiler/express`, `/fastify`, `/nestjs`, `/hono` | Framework adapters                                                          | planned       |
| `@apiprofiler/ui`                                      | Web UI and toolbar, precompiled, served locally                             | planned       |
| `@apiprofiler/mcp`                                     | MCP server, over HTTP and stdio                                             | planned       |
| `@apiprofiler/vite`                                    | Toolbar for frontends served by Vite                                        | planned       |
| `@apiprofiler/cli`                                     | The `apiprofiler` command: `init`, `dev`, `open`, `mcp`, `run`              | name reserved |
| `@apiprofiler/create`                                  | `npm init @apiprofiler`                                                     | name reserved |

## Requirements

- **Node.js 22.15 or later** (the floor set by `@fastify/otel`). Bun and Deno are not covered by the
  first release.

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
