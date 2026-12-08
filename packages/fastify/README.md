<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/fastify

Fastify adapter of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler for
JavaScript backends, with a toolbar, a web UI and an MCP server.

```js
import profiler from '@apiprofiler/fastify';

await app.register(profiler);
```

The plugin adds what only Fastify knows to each profile (route, handler, parameters, errors) and
serves the profiler under `/_profiler`. Fastify 5.

Setup, panels and options: the [apiprofiler README](https://github.com/jul6art/apiprofiler#readme).
