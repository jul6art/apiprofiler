<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/hono

Hono adapter of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler for
JavaScript backends, with a toolbar, a web UI and an MCP server.

```js
import { profiler } from '@apiprofiler/hono';

app.use(profiler());
```

The middleware adds what only Hono knows to each profile (route, handler, parameters, errors, the
views `c.render` renders, the inputs Hono's validators refuse) and serves the profiler under
`/_profiler`. Hono 4.8 and later, served by `@hono/node-server` or called with `app.request()`.

Setup, panels and options: the [apiprofiler README](https://github.com/jul6art/apiprofiler#readme).
