import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The folder of a package as the code that `require` belongs to would load it, or nothing when it
 * is not installed. Looked for in the node_modules folders `require` searches, not through the
 * package's exports, which may leave its package.json out (hono), nor upwards from its entry point,
 * which may stop at a package.json of a build folder (`dist/cjs/package.json`).
 */
export function packageDirectory(require: NodeJS.Require, name: string): string | undefined {
  for (const folder of require.resolve.paths(name) ?? []) {
    const directory = join(folder, name);
    if (existsSync(join(directory, 'package.json'))) return directory;
  }
  return undefined;
}
