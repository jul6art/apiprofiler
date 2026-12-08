// Requests that query MongoDB through Mongoose and through the driver, under the preload. Prints
// the tokens of the requests. Needs a MongoDB server: APIPROFILER_TEST_MONGODB=mongodb://….
import { createServer } from 'node:http';
import mongoose from 'mongoose';

const url = process.env.APIPROFILER_TEST_MONGODB ?? 'mongodb://127.0.0.1:27017';
await mongoose.connect(url, { dbName: `apiprofiler-${process.pid}` });
const User = mongoose.model('User', new mongoose.Schema({ name: String, email: String }));

const server = createServer(async (request, response) => {
  if (request.url === '/users') {
    await User.create({ name: 'Ada', email: 'ada@example.com' });
    const users = await User.find({ name: 'Ada' });
    response.end(String(users.length));
  } else {
    // The driver, without Mongoose.
    await mongoose.connection.db.collection('logs').insertOne({ at: new Date() });
    response.end('ok');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const tokens = {};
for (const path of ['/users', '/driver']) {
  const answer = await fetch(`http://localhost:${server.address().port}${path}`);
  await answer.text();
  tokens[path] = answer.headers.get('x-debug-token');
}
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
console.log(JSON.stringify(tokens));
