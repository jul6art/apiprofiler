import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { ProfilerOptions } from './options.ts';

/** Names of the configuration file, looked for at the root of the project, in this order. */
export const CONFIG_FILES: readonly string[] = [
  'apiprofiler.config.ts',
  'apiprofiler.config.mts',
  'apiprofiler.config.mjs',
  'apiprofiler.config.js',
  'apiprofiler.config.cjs',
  'apiprofiler.config.json',
];

/** Gives a configuration file its type: `export default defineConfig({ … })`. */
export function defineConfig(options: ProfilerOptions): ProfilerOptions {
  return options;
}

/**
 * Reads the configuration file of the project, if it has one. It is read synchronously, with
 * `require()` (which loads ES modules from Node 22.12, and TypeScript where Node strips
 * types), so that the adapters can read it without the preload too.
 */
export function readConfigFile(
  root: string,
  log: (message: string) => void,
): { readonly options: ProfilerOptions; readonly file: string } | undefined {
  for (const name of CONFIG_FILES) {
    const file = join(root, name);
    if (!existsSync(file)) continue;
    if (/\.m?ts$/.test(name) && process.features.typescript === false) {
      log(
        `${name} needs a Node.js that strips TypeScript types (22.18 or later); rename it apiprofiler.config.mjs.`,
      );
      continue;
    }
    try {
      const loaded: unknown = name.endsWith('.json')
        ? JSON.parse(readFileSync(file, 'utf8'))
        : createRequire(join(root, 'package.json'))(file);
      const options = (loaded as { default?: unknown } | null)?.default ?? loaded;
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        log(`${name} must export an object of options: it is ignored.`);
        return undefined;
      }
      return { options: options as ProfilerOptions, file };
    } catch (error) {
      log(
        `${name} could not be read, it is ignored: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }
  return undefined;
}
