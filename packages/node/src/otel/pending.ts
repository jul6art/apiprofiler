import { context } from '@opentelemetry/api';
import { callSite } from '../api.ts';
import { getRuntime } from '../runtime.ts';
import { withPendingQuery } from './spans.ts';

/**
 * Runs a call to a connection pool with the line of the application that made it, and the values
 * of its query when the driver's span leaves them out: the pool runs the query later, on a
 * connection it waits for, where the stack no longer reaches the application. Outside a profile,
 * the call runs as it is. `below` is the wrapper the application called; `paramsOf` reads the
 * values, in a profile only.
 */
export function withCallSite(
  below: (...args: never[]) => unknown,
  run: () => unknown,
  paramsOf?: () => readonly unknown[] | undefined,
): unknown {
  const runtime = getRuntime();
  if (runtime?.currentProfile() === undefined) return run();
  const origin = callSite(runtime, below, true);
  const params = paramsOf?.();
  const pending = withPendingQuery(context.active(), {
    ...(origin === undefined ? {} : { origin }),
    ...(params === undefined ? {} : { params }),
  });
  return context.with(pending, run);
}
