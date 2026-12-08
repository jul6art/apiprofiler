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
