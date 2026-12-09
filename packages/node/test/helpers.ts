import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Profile, ProfileStorage } from '@apiprofiler/core';

/** Starts a `node:http` server on a free port. */
export async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch((error: unknown) => {
      response.statusCode = 500;
      response.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    server,
    url: `http://localhost:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Waits until the storage holds the profile of a token. */
export async function waitForProfile(
  storage: ProfileStorage,
  token: string | null,
): Promise<Profile> {
  if (token === null) throw new Error('The response has no X-Debug-Token header');
  for (let attempt = 0; attempt < 100; attempt++) {
    const profile = await storage.read(token);
    if (profile !== undefined) return profile;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Profile ${token} was never written`);
}

/**
 * Runs a fixture under the preload, with the profiles written to a directory; the fixture prints
 * the tokens of its requests by path, as JSON, on its last line. Returns the profiles by path.
 */
export async function runFixture(
  app: string,
  directory: string,
  env: Record<string, string> = {},
): Promise<Record<string, Profile>> {
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { openProfileStorage } = await import('@apiprofiler/core');
  const register = fileURLToPath(new URL('../dist/register.js', import.meta.url));
  const child = spawn(process.execPath, ['--import', register, app], {
    env: { ...process.env, APIPROFILER_DIR: directory, NODE_ENV: 'development', ...env },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  if (code !== 0) throw new Error(`The fixture failed (${code}):\n${stderr}`);
  const tokens = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as Record<string, string>;
  // Files, or the SQLite database the fixture was told to write.
  const storage = openProfileStorage({ directory });
  const profiles: Record<string, Profile> = {};
  for (const [path, token] of Object.entries(tokens)) {
    const profile = await storage.read(token);
    if (profile === undefined) throw new Error(`No profile for ${path}:\n${stderr}`);
    profiles[path] = profile;
  }
  return profiles;
}
