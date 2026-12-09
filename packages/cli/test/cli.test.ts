import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStorage } from '@apiprofiler/core';
import { describe, expect, it } from 'vitest';
import { nodeOptions, runtimeArgs } from '../src/dev.ts';

const BIN = fileURLToPath(new URL('../bin/apiprofiler.js', import.meta.url));

function run(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [BIN, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, stdout, stderr })));
}

describe('apiprofiler dev', () => {
  it('adds the preload to NODE_OPTIONS once', () => {
    expect(nodeOptions(undefined, ['--import=x', '--enable-source-maps'])).toBe(
      '--import=x --enable-source-maps',
    );
    expect(
      nodeOptions('--max-old-space-size=4096 --import=x', ['--import=x', '--enable-source-maps']),
    ).toBe('--max-old-space-size=4096 --import=x --enable-source-maps');
  });

  it('starts the command with the profiler running, and returns its exit code', async () => {
    const check =
      "process.stdout.write(String(globalThis[Symbol.for('apiprofiler.runtime')] !== undefined)); process.exit(3)";
    const result = await run(['dev', '--', process.execPath, '-e', check], {
      env: { APIPROFILER_DIR: join(tmpdir(), 'apiprofiler-cli-dev') },
    });
    expect(result.stdout).toBe('true');
    expect(result.code).toBe(3);
  }, 30_000);
});

describe('apiprofiler dev under Bun and Deno', () => {
  it('gives the preload to their own flag, since they read no NODE_OPTIONS', () => {
    expect(runtimeArgs('bun', ['src/server.ts'], '/r.js')).toEqual([
      '--preload',
      '/r.js',
      'src/server.ts',
    ]);
    expect(runtimeArgs('/usr/local/bin/bun', ['--watch', 'run', 'a.ts'], '/r.js')).toEqual([
      '--preload',
      '/r.js',
      '--watch',
      'run',
      'a.ts',
    ]);
    expect(runtimeArgs('deno', ['run', '-A', 'main.ts'], '/r.js')).toEqual([
      'run',
      '--preload',
      '/r.js',
      '-A',
      'main.ts',
    ]);
    expect(runtimeArgs('deno', ['task', 'dev'], '/r.js')).toEqual(['task', 'dev']);
    expect(runtimeArgs('node', ['server.js'], '/r.js')).toEqual(['server.js']);
    expect(runtimeArgs('fastify', ['start', 'app.js'], '/r.js')).toEqual(['start', 'app.js']);
    expect(runtimeArgs('bun', ['--preload', 'x.js', 'a.ts'], '/r.js')).toEqual([
      '--preload',
      'x.js',
      'a.ts',
    ]);
  });
});

describe('apiprofiler dev -- fastify start -w', () => {
  it('keeps the profiles out of what fastify-cli watches, its own list kept', () => {
    expect(runtimeArgs('fastify', ['start', '-w', '-l', 'info', '-P', 'app.js'])).toEqual([
      'start',
      '-w',
      '-l',
      'info',
      '-P',
      'app.js',
      '--ignore-watch=.apiprofiler',
    ]);
    expect(runtimeArgs('fastify', ['start', '--watch', '--ignore-watch', 'tmp', 'app.js'])).toEqual(
      ['start', '--watch', '--ignore-watch', 'tmp .apiprofiler', 'app.js'],
    );
    expect(runtimeArgs('fastify', ['start', '-w', '--ignore-watch=tmp', 'app.js'])).toEqual([
      'start',
      '-w',
      '--ignore-watch=tmp .apiprofiler',
      'app.js',
    ]);
  });
});

describe('apiprofiler run', () => {
  it('profiles a command as a whole, with its logs and exit code', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-run-'));
    try {
      const script =
        "console.log('migrating 3 tables'); console.warn('table users is large'); process.exitCode = 2";
      const result = await run(['run', '--', process.execPath, '-e', script], {
        env: { APIPROFILER_DIR: directory },
      });
      expect(result.code).toBe(2);
      const storage = new FileStorage({ directory });
      const [header] = await storage.list();
      expect(header).toMatchObject({
        type: 'command',
        summary: { exitCode: 2, counts: { logWarnings: 1 } },
      });
      expect(header?.summary.name).toContain('-e');
      const profile = await storage.read(header?.token ?? '');
      const logs = profile?.collectors['logs'] as { entries: { message: string }[] } | undefined;
      const messages = logs?.entries.map((entry) => entry.message);
      expect(messages).toEqual(['migrating 3 tables', 'table users is large']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('apiprofiler init', () => {
  it('sets an Express project up', async () => {
    const root = await mkdtemp(join(tmpdir(), 'apiprofiler-init-'));
    try {
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify(
          {
            name: 'demo',
            type: 'module',
            scripts: { dev: 'node server.js' },
            dependencies: { express: '^5.0.0' },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(root, 'server.js'),
        "import express from 'express';\n\nconst app = express();\napp.listen(3000);\n",
      );
      const result = await run(['init', '--yes', '--skip-install'], { cwd: root });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('apiprofiler init: express, npm');
      expect(result.stdout).toContain('+ app.use(profiler());');
      expect(await readFile(join(root, 'server.js'), 'utf8')).toBe(
        "import express from 'express';\nimport { profiler } from '@apiprofiler/express';\n\nconst app = express();\napp.use(profiler());\napp.listen(3000);\n",
      );
      expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts.dev).toBe(
        'apiprofiler dev -- node server.js',
      );
      expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('.apiprofiler/\n');
      const again = await run(['init', '--yes', '--skip-install'], { cwd: root });
      expect(again.stdout).toContain('Nothing to change');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it('asks before writing when not told --yes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'apiprofiler-init-'));
    try {
      await writeFile(join(root, 'package.json'), '{"name":"demo"}');
      const result = await run(['init'], { cwd: root });
      expect(result.code).toBe(1);
      expect(result.stdout).toContain('Run again with --yes');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('apiprofiler', () => {
  it('prints its help and refuses unknown commands', async () => {
    expect((await run(['--help'])).stdout).toContain('apiprofiler dev -- <command>');
    const unknown = await run(['nope']);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('Unknown command: nope');
  });
});
