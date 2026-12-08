<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img src=".github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
  </picture>
</p>

<h1 align="center">apiprofiler</h1>

A per-request profiler for JavaScript backends — in the spirit of the Symfony WebProfiler.

Every request, command or job produces one profile, identified by a token: request and response,
timeline, SQL, outgoing HTTP, logs, exceptions, configuration. Developers read it in a toolbar and a
web UI; coding agents read the same profiles through an MCP server.

- **Frameworks:** Express, Fastify, NestJS and Hono, plus a generic mode for any `node:http` server.
- **Collection:** automatic, through OpenTelemetry instrumentations and Node diagnostics channels.
- **Install:** one command, `npm init @apiprofiler`.

## Status

Work in progress: there is nothing to install yet. The `@apiprofiler` npm scope is reserved for this
project: `@apiprofiler/cli` (the `apiprofiler` command) and `@apiprofiler/create` (`npm init @apiprofiler`).

## License

MIT — see [LICENSE](LICENSE).
