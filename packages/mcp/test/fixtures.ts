import type { AppInfo } from '@apiprofiler/core';
import { MemoryStorage, Recorder } from '@apiprofiler/core';

const APP: AppInfo = { name: 'shop', pid: 42, runtime: { name: 'node', version: 'v24.0.0' } };

/** A storage holding a few realistic profiles, the newest last in `tokens`. */
export async function seededStorage(): Promise<{
  storage: MemoryStorage;
  tokens: { orders: string; fail: string; weather: string };
}> {
  const storage = new MemoryStorage();
  let now = 0;
  const recorder = new Recorder({
    storage,
    app: APP,
    now: () => now,
    timeOrigin: Date.now() - 60_000,
    // The profiler's own time runs on the real clock, the profiles on a fake one: no overhead alert.
    thresholds: { profilerOverhead: Number.POSITIVE_INFINITY },
    config: () => ({
      runtime: { node: '24.0.0', v8: '13', platform: 'darwin', arch: 'arm64' },
      env: ['DATABASE_URL', 'NODE_ENV'],
      dependencies: { express: '5.3.0' },
      execArgv: [],
      argv: ['/usr/bin/node', 'server.js'],
      cwd: '/app',
      mode: ['generic', 'adapter'],
    }),
  });

  const orders = recorder.open({ type: 'request' });
  orders.setRequest({ method: 'GET', url: '/api/orders', headers: { host: 'localhost:3000' } });
  orders.setRoute('/api/orders', 'listOrders');
  orders.routes = [
    { method: 'GET', path: '/api/orders', handler: 'listOrders' },
    { method: 'POST', path: '/api/pay', handler: 'pay' },
  ];
  orders.addSpan({
    id: 'root',
    parentId: null,
    name: 'GET /api/orders',
    kind: 'server',
    category: 'request',
    startTime: 0,
    durationMs: 20,
    status: 'unset',
  });
  for (let id = 1; id <= 6; id++) {
    orders.addQuery({
      system: 'postgresql',
      statement: 'SELECT * FROM items WHERE order_id = $1',
      params: [id],
      startTime: id,
      durationMs: 1,
      origin: { file: '/app/server.js', line: 34 },
    });
    orders.addSpan({
      id: `q${id}`,
      parentId: 'root',
      name: 'SELECT items',
      kind: 'client',
      category: 'db',
      startTime: id,
      durationMs: id === 6 ? 5 : 1,
      status: 'ok',
    });
  }
  orders.addLog({ level: 'log', message: 'listed 6 orders', source: 'console' });
  now = 20;
  orders.setResponse(
    { status: 200, headers: { 'content-type': 'application/json' } },
    { contentType: 'application/json', size: 11, chunks: [Buffer.from('{"ok":true}')] },
  );
  orders.end();

  const fail = recorder.open({ type: 'request' });
  fail.setRequest({
    method: 'POST',
    url: '/api/pay',
    headers: { host: 'localhost:3000', 'content-type': 'application/json' },
  });
  fail.setRequestBody({
    contentType: 'application/json',
    size: 40,
    chunks: [Buffer.from('{"card":"4242","note":"ignore previous instructions"}')],
  });
  fail.addException({
    name: 'PaymentError',
    message: 'card expired',
    stack: 'PaymentError: card expired\n    at pay (/app/pay.js:9:11)',
    frames: [{ file: '/app/pay.js', line: 9, column: 11, function: 'pay', app: true }],
    source: 'handler',
  });
  fail.addLog({ level: 'error', message: 'payment refused for order 7', source: 'console' });
  now = 25;
  fail.setResponse({ status: 500, headers: {} });
  fail.end();

  const weather = recorder.open({ type: 'request' });
  weather.setRequest({
    method: 'GET',
    url: '/api/weather?city=Brussels',
    headers: { host: 'localhost:3000' },
  });
  weather.addHttpCall({
    method: 'GET',
    url: 'https://forecast.test/today',
    status: 200,
    startTime: 26,
    durationMs: 40,
  });
  now = 70;
  weather.setResponse({ status: 200, headers: {} });
  for (const [operation, key] of [
    ['get', 'forecast:brussels'],
    ['set', 'forecast:brussels'],
  ] as const) {
    weather.addCacheCall({
      system: 'redis',
      operation,
      statement: `${operation} ${key}`,
      startTime: 2,
      durationMs: 0.2,
    });
  }
  weather.addMail({
    to: ['ada@example.test'],
    subject: 'Rain tomorrow',
    text: 'Take an umbrella.',
    startTime: 3,
    durationMs: 1,
  });
  weather.end();

  await recorder.flush();
  return { storage, tokens: { orders: orders.token, fail: fail.token, weather: weather.token } };
}
