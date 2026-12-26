import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const FIXTURE = fileURLToPath(new URL('./fixtures/runtimes.mjs', import.meta.url));
const PRELOADED = fileURLToPath(new URL('./fixtures/runtimes-preload.mjs', import.meta.url));
const REGISTER = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const COMMANDS = {
  bun: ['bun', ['run', FIXTURE]],
  deno: ['deno', ['run', '--allow-all', '--node-modules-dir=manual', FIXTURE]],
} as const;

/** The same runtimes with the preload, which patches the libraries ahead of the application. */
const PRELOAD_COMMANDS = {
  bun: ['bun', ['--preload', REGISTER, PRELOADED]],
  deno: [
    'deno',
    ['run', '--allow-all', '--node-modules-dir=manual', '--preload', REGISTER, PRELOADED],
  ],
} as const;

function installed(command: string): boolean {
  return spawnSync(command, ['--version'], { encoding: 'utf8' }).status === 0;
}

describe.each(Object.entries(COMMANDS))('under %s', (name, [command, args]) => {
  it.skipIf(!installed(command))(
    'profiles Hono, Express and Fastify, logs included',
    () => {
      const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
      if (result.status !== 0)
        throw new Error(`${name} failed (${result.status}):\n${result.stderr}`);
      const reports = result.stdout
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      // The whole output in the message: a runtime that fails on a CI runner says why.
      expect(reports, `${result.stdout}\n${result.stderr}`).toEqual([
        {
          runtime: name,
          framework: 'hono',
          status: 200,
          route: '/users/:id',
          // Deno.serve does not tell its port to the handler.
          port: name === 'bun',
          logs: ['hono 1'],
        },
        {
          runtime: name,
          framework: 'express',
          status: 200,
          route: '/users/:id',
          port: true,
          logs: ['express 2'],
        },
        {
          runtime: name,
          framework: 'fastify',
          status: 200,
          route: '/users/:id',
          port: true,
          logs: ['fastify 3'],
        },
      ]);
    },
    90_000,
  );
});

describe.each(Object.entries(PRELOAD_COMMANDS))(
  'under %s, with the preload',
  (name, [command, args]) => {
    it.skipIf(!installed(command))(
      "profiles a node:http server's requests, their SQL and their outgoing calls",
      async () => {
        const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-runtime-'));
        try {
          const result = spawnSync(command, args, {
            cwd: ROOT,
            encoding: 'utf8',
            timeout: 60_000,
            env: { ...process.env, APIPROFILER_DIR: directory, NODE_ENV: 'development' },
          });
          if (result.status !== 0)
            throw new Error(`${name} failed (${result.status}):\n${result.stderr}`);
          const line = result.stdout.split('\n').find((text) => text.startsWith('{"runtime"'));
          expect(line, `${result.stdout}\n${result.stderr}`).toBeDefined();
          expect(JSON.parse(line as string)).toEqual({
            runtime: name,
            token: true,
            queries: ['SELECT 1 AS one'],
            calls: [['GET', 200]],
            linked: true,
            logs: ['outer done'],
          });
          // Nothing the preload did went wrong.
          expect(result.stderr).not.toMatch(/internal error/);
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      },
      90_000,
    );
  },
);
