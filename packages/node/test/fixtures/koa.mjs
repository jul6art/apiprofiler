// A Koa application with @koa/router, under the preload. Prints the tokens of its requests.
import Router from '@koa/router';
import Koa from 'koa';

const app = new Koa();
const router = new Router();
app.use(async function timing(context, next) {
  await next();
  context.set('x-handled', 'yes');
});
router.get('/users/:id', (context) => {
  console.log(`user ${context.params.id}`);
  context.body = { id: context.params.id };
});
router.get('/fails', () => {
  throw new Error('koa handler failed');
});
app.use(router.routes());
app.on('error', () => {});

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const tokens = {};
for (const path of ['/users/7', '/fails']) {
  const answer = await fetch(`http://localhost:${server.address().port}${path}`);
  await answer.text();
  tokens[path] = answer.headers.get('x-debug-token');
}
server.close();
console.log(JSON.stringify(tokens));
