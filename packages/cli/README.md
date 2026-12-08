<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/cli

Command line of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler for JavaScript
backends (Express, Fastify, NestJS, Hono), with a toolbar, a web UI and an MCP server.

```sh
npx apiprofiler init                      # adapter, dev script, .gitignore, MCP server, shown before writing
npx apiprofiler dev -- node src/server.js # run a command with the profiler preloaded
npx apiprofiler mcp                       # serve the profiles to a coding agent over stdio
```

Work in progress: nothing is released yet; the published 0.0.x versions only reserve the name.
