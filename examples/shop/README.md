# Shop demo

A small Express shop on an in-memory Postgres ([PGlite](https://pglite.dev)), with the problems a
profiler is for: an N+1, an outgoing call, an error with a cause, a blocked event loop, a `dump()`.

```sh
npm ci
npm run demo
```

Then open <http://localhost:3000>, follow the links, and open <http://localhost:3000/_profiler>.
Every response also carries its profile in its headers:

```sh
curl -i http://localhost:3000/api/orders
```

`npm run demo` builds the packages and starts the server under the preload
(`node --import @apiprofiler/node/register`), as `apiprofiler dev` will. Profiles are written to
`.apiprofiler/` at the root of the repository. Set `PORT` to use another port.
