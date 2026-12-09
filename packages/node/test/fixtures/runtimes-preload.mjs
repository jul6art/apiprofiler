// A node:http server under Bun or Deno with the preload: a pg query and an outgoing fetch in a
// request, then what its profile holds, as one line of JSON.
import { createServer } from 'node:http';
import { openProfileStorage } from '@apiprofiler/core';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';

const db = await PGlite.create();
const socket = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
await socket.start();
const pool = new pg.Pool({
  connectionString: `postgres://postgres@${socket.getServerConn()}/postgres`,
  max: 1,
});
const server = createServer(async (request, response) => {
  if (request.url === '/inner') return response.end('inner');
  await pool.query('SELECT 1 AS one');
  await (await fetch(`http://127.0.0.1:${server.address().port}/inner`)).text();
  console.log('outer done');
  response.end('ok');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const answer = await fetch(`http://127.0.0.1:${server.address().port}/outer`);
await answer.text();
const token = answer.headers.get('x-debug-token');
const storage = openProfileStorage();
let profile;
for (let attempt = 0; attempt < 100 && profile === undefined; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 20));
  profile = token === null ? undefined : await storage.read(token);
}
console.log(
  JSON.stringify({
    runtime: process.versions.bun === undefined ? 'deno' : 'bun',
    token: token !== null,
    queries: profile?.collectors.db?.queries.map((query) => query.statement) ?? [],
    calls: profile?.collectors.httpClient?.calls.map((call) => [call.method, call.status]) ?? [],
    linked: profile?.collectors.httpClient?.calls[0]?.profileToken !== undefined,
    logs: profile?.collectors.logs?.entries.map((entry) => entry.message) ?? [],
  }),
);
await pool.end();
await socket.stop();
server.close();
process.exit(0);
