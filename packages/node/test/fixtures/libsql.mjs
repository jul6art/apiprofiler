// A request that queries a local database through @libsql/client, under the preload. Prints the
// token of the request.
import { createServer } from 'node:http';
import { createClient } from '@libsql/client';

const client = createClient({ url: ':memory:' });
await client.execute('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)');

const server = createServer(async (_request, response) => {
  await client.execute({ sql: 'INSERT INTO notes (body) VALUES (?)', args: ['first'] });
  const { rows } = await client.execute({ sql: 'SELECT * FROM notes WHERE id = ?', args: [1] });
  response.end(JSON.stringify(rows));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const answer = await fetch(`http://localhost:${server.address().port}/notes`);
await answer.text();
server.close();
client.close();
console.log(JSON.stringify({ '/notes': answer.headers.get('x-debug-token') }));
