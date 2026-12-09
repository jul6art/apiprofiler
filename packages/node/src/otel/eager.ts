import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, join } from 'node:path';
import type { Instrumentation } from '@opentelemetry/instrumentation';
import { ensureRequestProfile } from '../http-server.ts';
import type { Runtime } from '../runtime.ts';

/** A runtime without Node's module loading hooks: Bun, or Deno. */
export function lacksModuleHooks(): boolean {
  return (
    (process.versions as { bun?: string }).bun !== undefined ||
    (globalThis as { Deno?: unknown }).Deno !== undefined
  );
}

interface Definition {
  readonly name: string;
  readonly files?: readonly { readonly name: string }[];
  moduleExports?: unknown;
}

/** The handler OpenTelemetry runs when a module it observes is loaded. */
type OnRequire = (
  definition: Definition,
  exports: unknown,
  name: string,
  baseDir?: string,
) => unknown;

/**
 * Bun and Deno have no hook for the modules an application loads: the instrumentations would
 * patch nothing. The preload loads them itself first, the libraries it observes that the
 * project depends on and Node's own modules (http, https), and hands each to its
 * instrumentation as a load would. The application's later import gets the same module, its
 * classes patched. A library that fails to load or to patch is left as it is.
 */
export function patchEagerly(
  runtime: Runtime,
  installed: readonly Instrumentation[],
  definitionsOf: (instrumentation: Instrumentation) => readonly Definition[],
): void {
  const manifest = join(runtime.projectRoot, 'package.json');
  const require = createRequire(manifest);
  const dependencies = dependenciesOf(manifest);
  for (const instrumentation of installed) {
    const onRequire = (instrumentation as unknown as { _onRequire?: OnRequire })._onRequire;
    if (typeof onRequire !== 'function') continue;
    for (const definition of definitionsOf(instrumentation)) {
      if (definition.moduleExports !== undefined) continue;
      try {
        if (isBuiltin(definition.name)) {
          const name = definition.name.replace(/^node:/, '');
          onRequire.call(instrumentation, definition, require(`node:${name}`), name);
          continue;
        }
        if (!dependencies.has(definition.name)) continue;
        const baseDir = packageDirectory(require, definition.name);
        if (baseDir === undefined) continue;
        onRequire.call(
          instrumentation,
          definition,
          require(definition.name),
          definition.name,
          baseDir,
        );
        // The package's own files some instrumentations patch (mysql2's pools, postgres.js'
        // queries): by their path, which a package's exports may not list.
        for (const file of definition.files ?? []) {
          const path = join(baseDir, file.name.slice(definition.name.length + 1));
          if (!existsSync(path)) continue;
          let exports: unknown;
          try {
            exports = require(path);
          } catch {
            // An optional part the application does not have either (pg's native client).
            continue;
          }
          onRequire.call(instrumentation, definition, exports, file.name, baseDir);
        }
      } catch (error) {
        runtime.reportError(
          new Error(`${definition.name} could not be instrumented ahead of the application.`, {
            cause: error,
          }),
        );
      }
    }
  }
  watchServers(runtime, require);
}

/**
 * Node's HTTP diagnostics channel opens each request's profile; Bun and Deno publish none. A
 * server's `request` event does it instead, before the application's listeners run.
 */
function watchServers(runtime: Runtime, require: NodeJS.Require): void {
  for (const name of ['node:http', 'node:https']) {
    const Server = (require(name) as { Server?: { prototype?: Record<string, unknown> } }).Server;
    const prototype = Server?.prototype;
    const emit = prototype?.['emit'];
    if (prototype === undefined || typeof emit !== 'function') continue;
    prototype['emit'] = function (this: unknown, event: unknown, ...args: unknown[]): unknown {
      if (event === 'request') {
        const [request, response] = args as [IncomingMessage, ServerResponse];
        ensureRequestProfile(runtime, request, response);
        // The rest of the request runs with its profile current.
        const profile = runtime.context.getStore();
        if (profile !== undefined)
          return runtime.context.run(profile, () => emit.call(this, event, ...args));
      }
      return emit.call(this, event, ...args);
    };
  }
}

/** The names of the project's dependencies, those the application may load. */
function dependenciesOf(manifest: string): Set<string> {
  try {
    const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as Record<
      string,
      Record<string, unknown> | undefined
    >;
    return new Set(
      ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((key) =>
        Object.keys(parsed[key] ?? {}),
      ),
    );
  } catch {
    return new Set();
  }
}

/** The folder of an installed package, from its package.json. */
function packageDirectory(require: NodeJS.Require, name: string): string | undefined {
  try {
    return dirname(require.resolve(`${name}/package.json`));
  } catch {
    // A package whose exports leave its package.json out: from its entry point, upwards.
    try {
      let directory = dirname(require.resolve(name));
      while (!existsSync(join(directory, 'package.json'))) {
        const parent = dirname(directory);
        if (parent === directory) return undefined;
        directory = parent;
      }
      return directory;
    } catch {
      return undefined;
    }
  }
}
