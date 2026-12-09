import type { EventEmitter } from 'node:events';
import { callSite } from './api.ts';
import { getRuntime } from './runtime.ts';

export interface WatchEventsOptions {
  /** The name of the emitter in the Events panel. Defaults to its class. */
  readonly name?: string;
}

const WATCHED = Symbol.for('apiprofiler.watchEvents');

/**
 * Records the events an application's emitter emits during a profile, in the Events panel: the
 * event, the listeners it reached, the time spent in them, and where it was emitted. The
 * arguments are not kept. Call it once, where the emitter is created; it returns the function
 * that stops watching.
 *
 * ```ts
 * export const bus = new EventEmitter();
 * watchEvents(bus, { name: 'bus' });
 * ```
 */
export function watchEvents(emitter: EventEmitter, options: WatchEventsOptions = {}): () => void {
  const target = emitter as EventEmitter & { [WATCHED]?: () => void };
  const existing = target[WATCHED];
  if (existing !== undefined) return existing;
  const name = options.name ?? emitter.constructor.name;
  const original = Object.hasOwn(emitter, 'emit') ? emitter.emit : undefined;
  const inherited = emitter.emit;

  const emit = function (this: EventEmitter, event: string | symbol, ...args: unknown[]): boolean {
    const runtime = getRuntime();
    const profile = runtime?.currentProfile();
    if (runtime === undefined || profile === undefined) return inherited.call(this, event, ...args);
    const origin = callSite(runtime, emit, true);
    const listeners = this.listenerCount(event);
    const startTime = runtime.recorder.now();
    try {
      return inherited.call(this, event, ...args);
    } finally {
      try {
        profile.addEvent({
          emitter: name,
          event: typeof event === 'symbol' ? (event.description ?? 'symbol') : event,
          listeners,
          startTime,
          durationMs: runtime.recorder.now() - startTime,
          ...(origin === undefined ? {} : { origin }),
        });
      } catch (error) {
        runtime.reportError(error);
      }
    }
  };

  emitter.emit = emit;
  const stop = (): void => {
    if (emitter.emit !== emit) return;
    if (original === undefined) delete (emitter as { emit?: unknown }).emit;
    else emitter.emit = original;
    delete target[WATCHED];
  };
  target[WATCHED] = stop;
  return stop;
}
