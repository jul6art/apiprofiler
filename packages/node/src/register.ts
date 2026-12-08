/**
 * The preload: `node --import @apiprofiler/node/register app.js`, which `apiprofiler dev`
 * sets up. It starts the profiler and enables the OpenTelemetry instrumentations before the
 * application loads the libraries they observe, as ES modules or CommonJS.
 */
import { register } from 'node:module';
import { createAddHookMessageChannel } from 'import-in-the-middle';
import { installBridge } from './otel/bridge.ts';
import { start } from './runtime.ts';

const runtime = start();

if (runtime !== undefined) {
  try {
    const { registerOptions, waitForAllMessagesAcknowledged } = createAddHookMessageChannel();
    register('import-in-the-middle/hook.mjs', import.meta.url, registerOptions);
    if (installBridge(runtime)) await waitForAllMessagesAcknowledged();
  } catch (error) {
    runtime.log('the OpenTelemetry instrumentations could not be loaded: reduced mode.');
    runtime.reportError(error);
  }
}
