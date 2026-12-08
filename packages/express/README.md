<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/express

Express adapter of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler for
JavaScript backends, with a toolbar, a web UI and an MCP server.

```js
import { profiler } from '@apiprofiler/express';

app.use(profiler());
```

The adapter adds what only Express knows to each profile (route, handler, parameters, errors passed
to `next`) and serves the profiler under `/_profiler`. Express 4 and 5.

Setup, panels and options: the [apiprofiler README](https://github.com/jul6art/apiprofiler#readme).
