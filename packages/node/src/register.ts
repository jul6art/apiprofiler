/**
 * The preload: `node --import @apiprofiler/node/register app.js`, which `apiprofiler dev`
 * sets up. It starts the profiler and enables the OpenTelemetry instrumentations before the
 * application loads the libraries they observe, as ES modules or CommonJS.
 */
import { register } from 'node:module';
import { createAddHookMessageChannel } from 'import-in-the-middle';
import {
  register as registerSyncHooks,
  supportsSyncHooks,
} from 'import-in-the-middle/register-hooks.mjs';
import { watchFetchCalls } from './fetch-calls.ts';
import { attachBridge, otelMode } from './otel/attach.ts';
import { installBridge } from './otel/bridge.ts';
import { lacksModuleHooks } from './otel/eager.ts';
import { start } from './runtime.ts';

const runtime = start();
// apiprofiler run: the whole process is one command profile.
const command = process.env['APIPROFILER_RUN'];
if (runtime !== undefined && command !== undefined && command !== '') runtime.startCommand(command);

if (runtime !== undefined) {
  const mode = otelMode(runtime);
  try {
    if (mode === 'attach') {
      // The application brings its SDK and its instrumentations: join them, add none.
      attachBridge(runtime);
    } else if (mode === 'own') {
      if (lacksModuleHooks()) {
        // Bun and Deno: no hook for the modules the application loads, and Bun says it has
        // module.registerHooks, which it has not.
        installBridge(runtime, true);
        // Their fetch is their own: this records its calls, undici's instrumentation is left out.
        if (!runtime.options.disabledCollectors.includes('httpClient')) watchFetchCalls(runtime);
      } else if (supportsSyncHooks()) {
        // In-thread hooks (module.registerHooks): Node 26 deprecates module.register().
        registerSyncHooks();
        installBridge(runtime);
      } else {
        const { registerOptions, waitForAllMessagesAcknowledged } = createAddHookMessageChannel();
        register('import-in-the-middle/hook.mjs', import.meta.url, registerOptions);
        if (installBridge(runtime)) await waitForAllMessagesAcknowledged();
      }
    }
  } catch (error) {
    runtime.log('the OpenTelemetry bridge could not be set up: reduced mode.');
    runtime.reportError(error);
  }
}
