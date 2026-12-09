// A request that queries MySQL through a mysql2/promise pool, under the preload, then the plan of
// one of its queries from the profiler. Prints the token and the plan. The database:
// APIPROFILER_TEST_MYSQL=mysql://….
import { createServer } from 'node:http';
import mysql from 'mysql2/promise';

const pool = mysql.createPool({ uri: process.env.APIPROFILER_TEST_MYSQL, connectionLimit: 2 });
const table = `users_${process.pid}`;
await pool.query(`CREATE TABLE ${table} (id int AUTO_INCREMENT PRIMARY KEY, name varchar(50))`);

const server = createServer(async (_request, response) => {
  await pool.query(`INSERT INTO ${table} (name) VALUES (?), (?)`, ['Ada', 'Grace']);
  const [rows] = await pool.query(`SELECT id, name FROM ${table} WHERE id > ?`, [0]);
  response.end(String(rows.length));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  const answer = await fetch(`http://localhost:${server.address().port}/`);
  await answer.text();
  const token = answer.headers.get('x-debug-token');
  // The profile is written after the response.
  let plan;
  for (let attempt = 0; attempt < 50 && plan === undefined; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const explained = await fetch(
      `http://127.0.0.1:${process.env.APIPROFILER_PORT}/_profiler/api/profiles/${token}/queries/2/explain`,
      { method: 'POST' },
    );
    if (explained.status === 200) plan = (await explained.json()).plan;
  }
  console.log(JSON.stringify({ token, plan }));
} finally {
  await pool.query(`DROP TABLE ${table}`);
  await pool.end();
  server.close();
}
