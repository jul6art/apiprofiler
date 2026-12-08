import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const FIXTURE = fileURLToPath(new URL('./fixtures/runtimes.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const COMMANDS = {
  bun: ['bun', ['run', FIXTURE]],
  deno: ['deno', ['run', '--allow-all', '--node-modules-dir=manual', FIXTURE]],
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
        { runtime: name, framework: 'hono', status: 200, route: '/users/:id', logs: ['hono 1'] },
        {
          runtime: name,
          framework: 'express',
          status: 200,
          route: '/users/:id',
          logs: ['express 2'],
        },
        {
          runtime: name,
          framework: 'fastify',
          status: 200,
          route: '/users/:id',
          logs: ['fastify 3'],
        },
      ]);
    },
    90_000,
  );
});
