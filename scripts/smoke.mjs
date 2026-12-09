// Packs the public packages, installs them in a new Express project as a user would, and checks
// that init, apiprofiler dev, the profile headers, the UI and the MCP server over stdio work
// outside the monorepo. Run after a build: npm run smoke.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const PACKAGES = ['core', 'ui', 'mcp', 'node', 'express', 'cli'];
const work = await mkdtemp(join(tmpdir(), 'apiprofiler-smoke-'));
const packs = join(work, 'packs');
const app = join(work, 'app');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (file, args, cwd) =>
  execFileSync(file, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const check = (condition, message) => {
  if (!condition) throw new Error(`Smoke test failed: ${message}`);
  console.log(`ok - ${message}`);
};

let server;
try {
  await import('node:fs/promises').then(({ mkdir }) => Promise.all([mkdir(packs), mkdir(app)]));
  const tarballs = PACKAGES.map((name) => {
    const output = run(
      npm,
      ['pack', '--workspace', `@apiprofiler/${name}`, '--pack-destination', packs, '--json'],
      root,
    );
    const [{ filename, files }] = JSON.parse(output);
    const junk = files
      .map((file) => file.path)
      .filter((path) => /tsbuildinfo|(^|\/)test\/|\.test\./.test(path));
    check(
      junk.length === 0,
      `@apiprofiler/${name} packs only what it ships${junk.length === 0 ? '' : `: ${junk.join(', ')}`}`,
    );
    return join(packs, filename);
  });

  await writeFile(
    join(app, 'package.json'),
    JSON.stringify(
      { name: 'smoke-app', private: true, type: 'module', scripts: { dev: 'node server.js' } },
      null,
      2,
    ),
  );
  await writeFile(
    join(app, 'server.js'),
    "import express from 'express';\n\nconst app = express();\napp.get('/hello/:name', function hello(request, response) {\n  response.json({ hello: request.params.name });\n});\napp.listen(Number(process.env.PORT), () => console.error('ready'));\n",
  );
  const cli = tarballs.pop();
  run(npm, ['install', '--no-audit', '--no-fund', 'express@5', '@types/node@22', ...tarballs], app);
  run(npm, ['install', '--no-audit', '--no-fund', '--save-dev', cli], app);
  check(true, 'the packages install in a new project');

  // TypeScript finds the types in a CommonJS project too: "module": "commonjs" resolves as node10,
  // which reads no exports map (NestJS projects before 11), and "nodenext" does.
  await writeFile(
    join(app, 'types.ts'),
    "import { profiler } from '@apiprofiler/express';\nimport { defineCollector } from '@apiprofiler/node';\n\nexport const middleware: (...args: any[]) => void = profiler();\nexport const collector = defineCollector<{ on: boolean }>({ title: 'Flags', panel: [] });\n",
  );
  const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  for (const module of ['commonjs', 'nodenext']) {
    const options = [
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--module',
      module,
      '--target',
      'es2023',
    ];
    run(process.execPath, [tsc, ...options, 'types.ts'], app);
    check(true, `TypeScript finds the types with "module": "${module}"`);
  }

  const init = run('npx', ['apiprofiler', 'init', '--yes', '--skip-install'], app);
  check(init.includes('apiprofiler init: express, npm'), 'init detects Express and npm');
  check(
    (await readFile(join(app, 'server.js'), 'utf8')).includes('app.use(profiler());'),
    'init adds the adapter',
  );

  const port = 4900 + Math.floor(Math.random() * 90);
  server = spawn(npm, ['run', 'dev'], {
    cwd: app,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
  });
  await new Promise((resolve, reject) => {
    let output = '';
    server.stderr.on('data', (chunk) => {
      output += chunk;
      if (output.includes('ready')) resolve();
    });
    server.on('exit', (code) => reject(new Error(`the app stopped (${code}):\n${output}`)));
    setTimeout(() => reject(new Error(`the app did not start:\n${output}`)), 30_000);
  });
  const response = await fetch(`http://localhost:${port}/hello/ada`);
  const token = response.headers.get('x-debug-token');
  await response.text();
  check(/^[0-9a-z]{14}$/.test(token ?? ''), 'apiprofiler dev profiles the request (X-Debug-Token)');
  const page = await fetch(`http://localhost:${port}/_profiler/${token}`);
  check(
    page.status === 200 && (await page.text()).includes('assets/client/main.js'),
    'the UI is served under /_profiler',
  );
  const script = await fetch(`http://localhost:${port}/_profiler/assets/client/main.js`);
  check(script.status === 200, 'the UI script is served');
  await new Promise((resolve) => setTimeout(resolve, 500));

  const answer = await new Promise((resolve, reject) => {
    const mcp = spawn('npx', ['apiprofiler', 'mcp'], {
      cwd: app,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let buffer = '';
    mcp.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const message = JSON.parse(line);
        if (message.id === 1) {
          mcp.stdin.write(
            `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
          );
          mcp.stdin.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_profile', arguments: { token } } })}\n`,
          );
        } else if (message.id === 2) {
          mcp.kill();
          resolve(message.result.content[0].text);
        }
      }
    });
    mcp.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } })}\n`,
    );
    setTimeout(() => {
      mcp.kill();
      reject(new Error('the MCP server did not answer'));
    }, 20_000);
  });
  check(
    String(answer).startsWith(`Profile ${token}: request answered 200`),
    'the MCP server reads the profile over stdio',
  );
  console.log('\nThe packages work outside the monorepo.');
} finally {
  if (server?.pid !== undefined) {
    try {
      process.kill(-server.pid);
    } catch {
      server.kill();
    }
  }
  await rm(work, { recursive: true, force: true });
}
