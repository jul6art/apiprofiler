import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { ActiveProfile } from '@apiprofiler/core';
import { describeError } from './exceptions.ts';
import type { ProfilerOptions } from './options.ts';
import { packageDirectory } from './packages.ts';
import type { Runtime } from './runtime.ts';
import { start } from './runtime.ts';

/** The package whose version is the framework's, when it is not named after it. */
const PACKAGES: Readonly<Record<string, string>> = { nestjs: '@nestjs/core' };

/**
 * Starts the profiler for a framework adapter: the adapter serves the UI in the application,
 * and its framework is named in every profile. Returns nothing when the profiler is off.
 */
export function startAdapter(
  framework: string,
  options: ProfilerOptions = {},
): Runtime | undefined {
  const runtime = start(options);
  if (runtime === undefined) return undefined;
  runtime.mounted = true;
  runtime.modes.add('adapter');
  runtime.framework = {
    name: framework,
    version: frameworkVersion(PACKAGES[framework] ?? framework, runtime.projectRoot) ?? 'unknown',
  };
  return runtime;
}

/** Records an error thrown by a route handler. */
export function recordHandlerError(
  runtime: Runtime,
  profile: ActiveProfile | undefined,
  error: unknown,
): void {
  try {
    profile?.addException(
      { ...describeError(error, (file) => runtime.isProfilerFile(file)), source: 'handler' },
      error,
    );
  } catch (failure) {
    runtime.reportError(failure);
  }
}

/** The installed version of a package, as the project resolves it. */
export function frameworkVersion(name: string, projectRoot: string): string | undefined {
  try {
    const directory = packageDirectory(createRequire(join(projectRoot, 'package.json')), name);
    if (directory === undefined) return undefined;
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as {
      version?: unknown;
    };
    return typeof manifest.version === 'string' ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}
