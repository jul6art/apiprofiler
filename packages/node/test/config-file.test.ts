import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readConfigFile } from '../src/config-file.ts';

let root: string;
let messages: string[];
const log = (message: string): void => {
  messages.push(message);
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'apiprofiler-config-'));
  messages = [];
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'app', type: 'module' }));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('readConfigFile', () => {
  it('reads nothing when there is no file', () => {
    expect(readConfigFile(root, log)).toBeUndefined();
  });

  it('reads an ES module, a CommonJS file and JSON', async () => {
    await writeFile(
      join(root, 'apiprofiler.config.mjs'),
      "export default { path: '/debug', ide: 'cursor' };",
    );
    expect(readConfigFile(root, log)?.options).toEqual({ path: '/debug', ide: 'cursor' });
    await rm(join(root, 'apiprofiler.config.mjs'));
    await writeFile(join(root, 'apiprofiler.config.cjs'), 'module.exports = { toolbar: false };');
    expect(readConfigFile(root, log)?.options).toEqual({ toolbar: false });
    await rm(join(root, 'apiprofiler.config.cjs'));
    await writeFile(join(root, 'apiprofiler.config.json'), '{ "capture": { "bodies": false } }');
    expect(readConfigFile(root, log)?.options).toEqual({ capture: { bodies: false } });
  });

  it.skipIf(process.features.typescript === false)(
    'reads TypeScript where Node strips types',
    async () => {
      await writeFile(
        join(root, 'apiprofiler.config.ts'),
        "const port: number = 7400;\nexport default { port, allowedHosts: ['api'] as string[] };",
      );
      expect(readConfigFile(root, log)?.options).toEqual({ port: 7400, allowedHosts: ['api'] });
    },
  );

  it('says why it ignores a file it cannot use', async () => {
    await writeFile(join(root, 'apiprofiler.config.mjs'), 'export default 42;');
    expect(readConfigFile(root, log)).toBeUndefined();
    expect(messages).toEqual([
      'apiprofiler.config.mjs must export an object of options: it is ignored.',
    ]);
    // Another file: require() keeps the module it read.
    await rm(join(root, 'apiprofiler.config.mjs'));
    await writeFile(join(root, 'apiprofiler.config.js'), 'export default {');
    expect(readConfigFile(root, log)).toBeUndefined();
    expect(messages[1]).toMatch(/^apiprofiler\.config\.js could not be read, it is ignored: /);
  });
});
