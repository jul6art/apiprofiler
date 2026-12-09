// Requests that query SQLite through better-sqlite3 and through node:sqlite, under the preload.
// Prints the tokens of the requests.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import Database from 'better-sqlite3';

const better = new Database(':memory:');
better.exec(
  'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT); CREATE INDEX users_name ON users (name)',
);
better.prepare('INSERT INTO users (name) VALUES (?)').run('Ada');
const native = new DatabaseSync(':memory:');
native.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER)');

const server = createServer((request, response) => {
  if (request.url === '/better') {
    const user = better.prepare('SELECT * FROM users WHERE name = @name').get({ name: 'Ada' });
    const all = better.prepare('SELECT id FROM users WHERE id > ?').all(0);
    let seen = 0;
    for (const _row of better.prepare('SELECT * FROM users').iterate()) seen += 1;
    try {
      better.prepare('SELECT * FROM users WHERE id = ?').get(1, 2);
    } catch {}
    response.end(JSON.stringify({ user, all, seen }));
  } else {
    native.prepare('INSERT INTO orders (user_id) VALUES (?)').run(1);
    const rows = native.prepare('SELECT * FROM orders WHERE user_id = :user').all({ user: 1 });
    // Node 24's tagged templates.
    const tagged =
      typeof native.createTagStore === 'function'
        ? native.createTagStore().all`SELECT id FROM orders WHERE id = ${1}`
        : [];
    response.end(JSON.stringify({ rows, tagged }));
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const tokens = {};
for (const path of ['/better', '/native']) {
  const answer = await fetch(`http://localhost:${server.address().port}${path}`);
  await answer.text();
  tokens[path] = answer.headers.get('x-debug-token');
}
server.close();
console.log(JSON.stringify(tokens));
