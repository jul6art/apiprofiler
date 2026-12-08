#!/usr/bin/env node
// npm init @apiprofiler: installs the command line in the project, then runs apiprofiler init.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const manager = existsSync('pnpm-lock.yaml')
  ? 'pnpm'
  : existsSync('yarn.lock')
    ? 'yarn'
    : existsSync('bun.lock') || existsSync('bun.lockb')
      ? 'bun'
      : 'npm';

const steps = {
  npm: [
    ['npm', 'install', '--save-dev', '@apiprofiler/cli'],
    ['npx', 'apiprofiler', 'init'],
  ],
  pnpm: [
    ['pnpm', 'add', '-D', '@apiprofiler/cli'],
    ['pnpm', 'exec', 'apiprofiler', 'init'],
  ],
  yarn: [
    ['yarn', 'add', '-D', '@apiprofiler/cli'],
    ['yarn', 'apiprofiler', 'init'],
  ],
  bun: [
    ['bun', 'add', '-d', '@apiprofiler/cli'],
    ['bunx', 'apiprofiler', 'init'],
  ],
}[manager];

if (!existsSync('package.json')) {
  console.error(
    'Run npm init @apiprofiler at the root of a project: there is no package.json here.',
  );
  process.exit(1);
}

for (const [index, [command, ...args]] of steps.entries()) {
  const extra = index === steps.length - 1 ? process.argv.slice(2) : [];
  const result = spawnSync(command, [...args, ...extra], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    console.error(`\n${[command, ...args].join(' ')} failed.`);
    process.exit(result.status ?? 1);
  }
}
