import type { ExceptionSource } from '@apiprofiler/core';
import { describeError } from './exceptions.ts';
import type { Runtime } from './runtime.ts';

/**
 * Records process warnings, deprecations and uncaught errors. Only monitoring events are used:
 * listening to `uncaughtException` or `unhandledRejection` would change how the process dies.
 */
export function watchProcess(runtime: Runtime): () => void {
  const onWarning = (warning: Error & { code?: string }): void => {
    const profile = runtime.currentProfile();
    if (profile === undefined) return;
    profile.addLog({
      level: warning.name === 'DeprecationWarning' ? 'deprecation' : 'warn',
      message: `${warning.name}: ${warning.message}`,
      source: 'process',
      ...(typeof warning.code === 'string' ? { code: warning.code } : {}),
    });
  };

  const onUncaught = (error: unknown, origin: string): void => {
    try {
      const source: ExceptionSource =
        origin === 'unhandledRejection' ? 'unhandled-rejection' : 'uncaught';
      const profile = runtime.currentProfile() ?? onlyOpenProfile(runtime);
      profile?.addException(
        { ...describeError(error, (file) => runtime.isProfilerFile(file)), source },
        error,
      );
      // Without an `uncaughtException` listener, the process dies right after this monitor:
      // write what is open now, synchronously, so the crash can be read.
      if (process.listenerCount('uncaughtException') === 0) runtime.recorder.finishAllSync();
    } catch (failure) {
      runtime.reportError(failure);
    }
  };

  process.on('warning', onWarning);
  process.on('uncaughtExceptionMonitor', onUncaught);
  return () => {
    process.off('warning', onWarning);
    process.off('uncaughtExceptionMonitor', onUncaught);
  };
}

/** When nothing tells which profile an error belongs to, the only open one is a safe guess. */
function onlyOpenProfile(runtime: Runtime): ReturnType<Runtime['currentProfile']> {
  const open = [...runtime.recorder.active].filter((profile) => profile.isOpen);
  return open.length === 1 ? open[0] : undefined;
}
