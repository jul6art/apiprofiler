import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ViteDevServer } from 'vite';
import { createServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiprofiler } from '../src/index.ts';

let root: string;
let server: ViteDevServer;
let url: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'apiprofiler-vite-'));
  await writeFile(
    join(root, 'index.html'),
    '<!doctype html><html><head><title>App</title></head><body><div id="app"></div></body></html>',
  );
  server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [apiprofiler()],
    server: { port: 0, host: '127.0.0.1' },
  });
  await server.listen();
  const address = server.httpServer?.address() as AddressInfo | null | undefined;
  url = `http://127.0.0.1:${address?.port}`;
}, 30_000);

afterAll(async () => {
  await server.close();
  await rm(root, { recursive: true, force: true });
});

describe('the Vite plugin', () => {
  it("adds the toolbar's script to the page, and first in its head the one that watches its calls", async () => {
    const html = await (await fetch(url)).text();
    expect(html).toContain(
      '<script type="module" src="/@apiprofiler/assets/client/toolbar.js" data-apiprofiler-base="/@apiprofiler"></script>',
    );
    expect(html).toMatch(
      /<head>\s*<script src="\/@apiprofiler\/assets\/client\/calls\.js"><\/script>/,
    );
    const calls = await fetch(`${url}/@apiprofiler/assets/client/calls.js`);
    expect(calls.status).toBe(200);
    // A classic script: an import or export would not load before the page's scripts.
    expect(await calls.text()).not.toMatch(/^\s*(?:import|export)\b/m);
  });

  it('serves the toolbar, its modules and its stylesheet', async () => {
    const script = await fetch(`${url}/@apiprofiler/assets/client/toolbar.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(await script.text()).toContain("from './dom.js'");
    expect((await fetch(`${url}/@apiprofiler/assets/client/dom.js`)).status).toBe(200);
    const style = await fetch(`${url}/@apiprofiler/assets/toolbar.css`);
    expect(style.headers.get('content-type')).toBe('text/css; charset=utf-8');
  });

  it('serves nothing else from the UI package', async () => {
    const outside = await fetch(`${url}/@apiprofiler/assets/client/../../package.json`);
    expect(await outside.text()).not.toContain('"name": "@apiprofiler/ui"');
  });

  it('does nothing in a build, or when turned off', () => {
    expect(apiprofiler().apply).toBe('serve');
    const plugin = apiprofiler({ enabled: false });
    const transform = plugin.transformIndexHtml as () => unknown[];
    expect(transform()).toEqual([]);
  });
});
