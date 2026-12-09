// Requests that query PostgreSQL through postgres.js, under the preload. Prints the tokens of the
// requests. The database: APIPROFILER_TEST_POSTGRES=postgres://….
import { createServer } from 'node:http';
import postgres from 'postgres';

const sql = postgres(process.env.APIPROFILER_TEST_POSTGRES, { max: 1, onnotice: () => {} });
await sql`CREATE TABLE IF NOT EXISTS users (id serial PRIMARY KEY, name text)`;

const server = createServer(async (request, response) => {
  try {
    if (request.url === '/users') {
      await sql`INSERT INTO users (name) VALUES (${'Ada'})`;
      const users = await sql`SELECT id, name FROM users WHERE name = ${'Ada'}`;
      await sql.unsafe('SELECT count(*) FROM users WHERE id > $1', [0]);
      await sql`SELECT * FROM missing`.catch(() => {});
      response.end(String(users.length));
    } else {
      for (const id of [1, 2, 3, 4, 5]) await sql`SELECT name FROM users WHERE id = ${id}`;
      response.end('ok');
    }
  } catch (error) {
    response.statusCode = 500;
    response.end(String(error));
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const tokens = {};
for (const path of ['/users', '/loop']) {
  const answer = await fetch(`http://localhost:${server.address().port}${path}`);
  const text = await answer.text();
  if (answer.status !== 200) throw new Error(text);
  tokens[path] = answer.headers.get('x-debug-token');
}
// The plans of the first request's INSERT and SELECT, from the profiler, which has no pg pool:
// through the application's sql. The profile is written after the response.
const plans = [];
for (const id of [1, 2]) {
  let plan;
  for (let attempt = 0; attempt < 50 && plan === undefined; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const explained = await fetch(
      `http://127.0.0.1:${process.env.APIPROFILER_PORT}/_profiler/api/profiles/${tokens['/users']}/queries/${id}/explain`,
      { method: 'POST' },
    );
    const body = await explained.json();
    if (explained.status === 200) plan = body.plan;
    else if (explained.status !== 404) throw new Error(body.error);
  }
  plans.push(plan);
}
const [{ count }] = await sql`SELECT count(*)::int AS count FROM users`;
await sql`DROP TABLE users`;
await sql.end();
server.close();
console.log(JSON.stringify({ plans, count }));
console.log(JSON.stringify(tokens));
