<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/cli

Command line of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler for JavaScript
backends (Express, Fastify, NestJS, Hono), with a toolbar, a web UI and an MCP server.

```sh
npx apiprofiler init                      # adapter, dev script, .gitignore, MCP server, shown before writing
npx apiprofiler dev -- node src/server.js # run a command with the profiler preloaded
npx apiprofiler run -- node src/seed.js   # profile a script or a job as a whole, exit code included
npx apiprofiler open latest               # the UI of .apiprofiler/, even with the application stopped
npx apiprofiler import profile.json       # put a profile file someone sent in .apiprofiler/
npx apiprofiler mcp                       # serve the profiles to a coding agent over stdio
```

Setup, panels and options: the [apiprofiler README](https://github.com/jul6art/apiprofiler#readme).
