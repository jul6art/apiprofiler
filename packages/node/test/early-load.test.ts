import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REGISTER = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const EARLY = fileURLToPath(new URL('./fixtures/early-load.cjs', import.meta.url));

/** The standard error of a process that runs nothing, with the preload and the given flags. */
async function startupOf(flags: readonly string[]): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-early-'));
  try {
    const child = spawn(process.execPath, [...flags, '-e', ''], {
      env: { ...process.env, APIPROFILER_DIR: directory, NODE_ENV: 'development' },
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    await new Promise((resolve) => child.on('close', resolve));
    return stderr;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe('a library loaded before the preload', () => {
  it('is named at startup: what it does is not profiled', async () => {
    const stderr = await startupOf(['--require', EARLY, '--import', REGISTER]);
    expect(stderr).toMatch(/pg, pg-pool, express were loaded before the preload/);
    expect(stderr).toMatch(/apiprofiler dev/);
  }, 30_000);

  it('is named whatever the order of the flags: --require runs before --import', async () => {
    const stderr = await startupOf(['--import', REGISTER, '--require', EARLY]);
    expect(stderr).toMatch(/loaded before the preload/);
  }, 30_000);

  it('is not mentioned when nothing is loaded before the preload', async () => {
    expect(await startupOf(['--import', REGISTER])).not.toMatch(/loaded before the preload/);
  }, 30_000);
});
