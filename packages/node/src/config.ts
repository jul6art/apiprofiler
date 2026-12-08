import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { ConfigCollector } from '@apiprofiler/core';
import { createRedactor } from '@apiprofiler/core';

interface PackageJson {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

/**
 * The configuration panel: runtime, environment variable names (never their values), the
 * installed version of each dependency of the project, and how the process was started.
 */
export async function collectConfig(projectRoot: string): Promise<ConfigCollector> {
  const redactor = createRedactor();
  let manifest: PackageJson = {};
  try {
    manifest = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    // No package.json: no dependencies to show.
  }

  const names = [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ]
    .filter((name, index, all) => all.indexOf(name) === index)
    .sort();
  const require = createRequire(join(projectRoot, 'package.json'));
  const dependencies: Record<string, string> = {};
  await Promise.all(
    names.map(async (name) => {
      dependencies[name] = (await installedVersion(require, projectRoot, name)) ?? 'not installed';
    }),
  );

  return {
    runtime: {
      node: process.versions.node,
      v8: process.versions.v8,
      platform: process.platform,
      arch: process.arch,
    },
    env: Object.keys(process.env).sort(),
    dependencies: Object.fromEntries(
      Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)),
    ),
    execArgv: process.execArgv.map((arg) => redactArgument(arg, redactor.isSensitiveKey)),
    argv: process.argv.map((arg) => redactArgument(arg, redactor.isSensitiveKey)),
    cwd: process.cwd(),
    mode: [],
  };
}

async function installedVersion(
  require: NodeJS.Require,
  projectRoot: string,
  name: string,
): Promise<string | undefined> {
  const direct = await readVersion(join(projectRoot, 'node_modules', name, 'package.json'), name);
  if (direct !== undefined) return direct;
  let directory: string;
  try {
    directory = dirname(require.resolve(name));
  } catch {
    return undefined; // Not resolvable from the project: a types-only package, for instance.
  }
  // Walk up from the entry point to the package's own manifest.
  for (let depth = 0; depth < 8; depth++) {
    const version = await readVersion(join(directory, 'package.json'), name);
    if (version !== undefined) return version;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

async function readVersion(path: string, name: string): Promise<string | undefined> {
  try {
    const manifest = JSON.parse(await readFile(path, 'utf8')) as {
      name?: unknown;
      version?: unknown;
    };
    return manifest.name === name && typeof manifest.version === 'string'
      ? manifest.version
      : undefined;
  } catch {
    return undefined;
  }
}

/** Hides the value of `--password=…`-like arguments. */
function redactArgument(argument: string, isSensitiveKey: (key: string) => boolean): string {
  const equals = argument.indexOf('=');
  if (equals === -1) return argument;
  return isSensitiveKey(argument.slice(0, equals).replace(/^-+/, ''))
    ? `${argument.slice(0, equals)}=[redacted]`
    : argument;
}
