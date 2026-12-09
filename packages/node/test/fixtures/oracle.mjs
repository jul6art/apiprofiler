// Requests that query Oracle through an oracledb pool, under the preload. Prints the tokens of the
// requests. The database: APIPROFILER_TEST_ORACLE=oracle://user:password@host:port/service.
import { createServer } from 'node:http';
import oracledb from 'oracledb';

const url = new URL(process.env.APIPROFILER_TEST_ORACLE);
const pool = await oracledb.createPool({
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  connectString: `${url.host}${url.pathname}`,
  poolMax: 2,
});
const table = `orders_${process.pid}`;
const setup = await pool.getConnection();
await setup.execute(`CREATE TABLE ${table} (id NUMBER PRIMARY KEY, customer VARCHAR2(40))`);
for (const [id, customer] of [
  [1, 'Ada'],
  [2, 'Grace'],
  [3, 'Linus'],
  [4, 'Barbara'],
  [5, 'Ken'],
])
  await setup.execute(`INSERT INTO ${table} VALUES (:id, :customer)`, { id, customer });
await setup.commit();
await setup.close();

const server = createServer(async (_request, response) => {
  const connection = await pool.getConnection();
  try {
    const { rows } = await connection.execute(`SELECT id FROM ${table} ORDER BY id`);
    for (const [id] of rows)
      await connection.execute(`SELECT customer FROM ${table} WHERE id = :id`, [id]);
    response.end(String(rows.length));
  } finally {
    await connection.close();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  const answer = await fetch(`http://localhost:${server.address().port}/orders`);
  await answer.text();
  console.log(JSON.stringify({ '/orders': answer.headers.get('x-debug-token') }));
} finally {
  const cleanup = await pool.getConnection();
  await cleanup.execute(`DROP TABLE ${table}`);
  await cleanup.close();
  await pool.close(0);
  server.close();
}
