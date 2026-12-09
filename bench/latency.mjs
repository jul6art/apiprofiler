// Median latency the profiler adds to the requests of an application: the same requests, one at
// a time, against the app with the profiler off, with the adapter alone, and under apiprofiler
// dev. A short pause between requests leaves the work done after each response (building and
// writing the profile) out of the next one, as in development. The app is the shop demo
// (Express and Postgres), or a small one on Fastify, NestJS or Hono, its data in memory.
//
// The budget: at most 0.5 ms added to a request, and 0.1 ms more for each SQL query and outgoing
// call it makes, counted from its profile. --tolerance multiplies it: shared CI runners vary twice
// over from one run to the next. Usage:
//   node bench/latency.mjs [--app shop|fastify|nestjs|hono] [--requests 1500] [--pause 2]
//     [--budget-ms 0.5] [--per-call-ms 0.1] [--tolerance 1]
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    requests: { type: 'string', default: '1500' },
    warmup: { type: 'string', default: '300' },
    pause: { type: 'string', default: '2' },
    'budget-ms': { type: 'string', default: '0.5' },
    'per-call-ms': { type: 'string', default: '0.1' },
    tolerance: { type: 'string', default: '1' },
    app: { type: 'string', default: 'shop' },
  },
});
const APPS = {
  shop: {
    file: 'examples/shop/server.mjs',
    ready: 'Shop demo on',
    paths: ['/api/orders/3', '/api/orders', '/api/weather'],
  },
  fastify: {
    file: 'bench/apps/fastify.mjs',
    ready: 'Bench app',
    paths: ['/api/orders/3', '/api/orders'],
  },
  nestjs: {
    file: 'bench/apps/nestjs.mjs',
    ready: 'Bench app',
    paths: ['/api/orders/3', '/api/orders'],
  },
  hono: {
    file: 'bench/apps/hono.mjs',
    ready: 'Bench app',
    paths: ['/api/orders/3', '/api/orders'],
  },
};
const APP = APPS[values.app];
if (APP === undefined) {
  console.error(`Unknown app ${values.app}: ${Object.keys(APPS).join(', ')}.`);
  process.exit(2);
}
const REQUESTS = Number(values.requests);
const WARMUP = Number(values.warmup);
const BUDGET_MS = Number(values['budget-ms']);
const PER_CALL_MS = Number(values['per-call-ms']);
const TOLERANCE = Number(values.tolerance);
const PAUSE = Number(values.pause);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = fileURLToPath(new URL('..', import.meta.url));
const server = join(root, APP.file);
const cli = join(root, 'packages/cli/bin/apiprofiler.js');
const PATHS = APP.paths;

// baseline: the profiler off; reduced: the adapter alone, without the preload; profiled: apiprofiler dev.
async function start(mode, port, directory) {
  const args = mode === 'profiled' ? [cli, 'dev', '--', process.execPath, server] : [server];
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      APIPROFILER_DIR: directory,
      APIPROFILER_PORT: String(port + 1),
      APIPROFILER_ENABLED: mode === 'baseline' ? '0' : '1',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    let output = '';
    child.stderr.on('data', (chunk) => {
      output += String(chunk);
      if (output.includes(APP.ready)) resolve();
    });
    child.on('exit', (code) => reject(new Error(`The server stopped (${code}):\n${output}`)));
  });
  return child;
}

const MODES = [
  ['baseline', 4100],
  ['reduced', 4200],
  ['profiled', 4300],
];

/** Requests to the three servers in turn, so that they all run under the same conditions. */
async function measure(path) {
  const urls = MODES.map(([, port]) => `http://127.0.0.1:${port}${path}`);
  for (let index = 0; index < WARMUP; index++) {
    for (const url of urls) await (await fetch(url)).arrayBuffer();
  }
  const durations = MODES.map(() => []);
  for (let index = 0; index < REQUESTS; index++) {
    const offset = index % MODES.length;
    for (let turn = 0; turn < MODES.length; turn++) {
      const mode = (turn + offset) % MODES.length;
      if (PAUSE > 0) await sleep(PAUSE);
      const started = performance.now();
      await (await fetch(urls[mode])).arrayBuffer();
      durations[mode].push(performance.now() - started);
    }
  }
  return durations.map((list) => {
    list.sort((a, b) => a - b);
    const at = (share) => list[Math.min(list.length - 1, Math.floor(list.length * share))];
    return { median: at(0.5), p95: at(0.95) };
  });
}

/** The SQL queries and outgoing calls of a path, from its profiles under apiprofiler dev. */
async function callsOf(path) {
  const { FileStorage } = await import(
    pathToFileURL(join(root, 'packages/core/dist/index.js')).href
  );
  const storage = new FileStorage({ directory });
  let calls = 0;
  for (const header of await storage.list({ urlContains: path, limit: 100 })) {
    if (new URL(header.summary.url ?? '/', 'http://localhost').pathname !== path) continue;
    calls = Math.max(calls, header.summary.counts.queries + header.summary.counts.httpCalls);
  }
  return calls;
}

const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-bench-'));
const results = [];
const children = [];
try {
  for (const [name, port] of MODES) children.push(await start(name, port, directory));
  for (const path of PATHS) {
    const [baseline, reduced, profiled] = await measure(path);
    results.push({
      path,
      baseline,
      reduced,
      profiled,
      calls: await callsOf(path),
      overhead: ((profiled.median - baseline.median) / baseline.median) * 100,
      reducedOverhead: ((reduced.median - baseline.median) / baseline.median) * 100,
    });
  }
} finally {
  for (const child of children) {
    child.kill();
    await new Promise((resolve) => child.on('close', resolve));
  }
  await rm(directory, { recursive: true, force: true });
}

const ms = (value) => `${value.toFixed(3)} ms`;
const added = (row) => row.profiled.median - row.baseline.median;
const budget = (row) => BUDGET_MS + PER_CALL_MS * row.calls;
console.log(
  `${REQUESTS} requests per path, one at a time, ${PAUSE} ms apart, after ${WARMUP} to warm up.\n`,
);
console.log(
  [
    'path'.padEnd(16),
    ...['off p50', 'reduced p50', 'full p50', 'off p95', 'full p95', 'reduced', 'full'].map(
      (title) => title.padStart(12),
    ),
    'added'.padStart(10),
    'calls'.padStart(6),
    'budget'.padStart(10),
  ].join(' '),
);
for (const row of results) {
  console.log(
    [
      row.path.padEnd(16),
      ...[
        row.baseline.median,
        row.reduced.median,
        row.profiled.median,
        row.baseline.p95,
        row.profiled.p95,
      ].map((value) => ms(value).padStart(12)),
      `+${row.reducedOverhead.toFixed(1)} %`.padStart(12),
      `+${row.overhead.toFixed(1)} %`.padStart(12),
      `+${Math.round(added(row) * 1000)} µs`.padStart(10),
      String(row.calls).padStart(6),
      `${Math.round(budget(row) * 1000)} µs`.padStart(10),
    ].join(' '),
  );
}
const failing = results.filter((row) => added(row) > budget(row) * TOLERANCE);
console.log(
  `\nBudget: ${BUDGET_MS} ms added to a request, and ${PER_CALL_MS} ms for each SQL query or outgoing call${TOLERANCE === 1 ? '' : `; fails above ${TOLERANCE} times the budget`}.`,
);
for (const row of failing) {
  console.log(
    `Over the budget: ${row.path}, +${ms(added(row))} for ${ms(budget(row))}${TOLERANCE === 1 ? '' : ` (× ${TOLERANCE})`}.`,
  );
}
process.exitCode = failing.length > 0 ? 1 : 0;
