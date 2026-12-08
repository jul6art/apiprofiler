import { getRuntime } from './runtime.ts';

interface ActorRef {
  readonly logic?: { readonly id?: unknown };
}

interface InspectionEvent {
  readonly type: string;
  readonly actorRef?: ActorRef;
  readonly event?: { readonly type?: unknown };
  readonly snapshot?: { readonly value?: unknown };
}

/** A state value as a path: `cart`, `payment.pending`, `{ a: x, b: y }` as `a.x, b.y`. */
function statePath(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null) return String(value);
  return Object.entries(value)
    .map(([key, child]) => {
      const rest = statePath(child);
      return rest === '' ? key : `${key}.${rest}`;
    })
    .join(', ');
}

/**
 * An XState inspector that lists in the workflow panel the transitions of the machines a request
 * drives: `createActor(machine, { inspect: xstateInspector() })`. The preload adds it to every
 * actor; another inspector the application gives still runs.
 */
export function xstateInspector(): (event: unknown) => void {
  const states = new WeakMap<object, string>();
  return (event) => {
    const inspection = event as InspectionEvent;
    if (inspection?.type !== '@xstate.snapshot') return;
    const actor = inspection.actorRef;
    const value = inspection.snapshot?.value;
    if (actor === undefined || value === undefined) return;
    const to = statePath(value);
    const from = states.get(actor);
    states.set(actor, to);
    if (from === to) return;
    const runtime = getRuntime();
    const profile = runtime?.currentProfile();
    if (runtime === undefined || profile === undefined) return;
    try {
      const id = actor.logic?.id;
      const event = inspection.event?.type;
      profile.addTransition({
        machine: typeof id === 'string' && id !== '' ? id : 'machine',
        event: typeof event === 'string' ? event : 'unknown',
        ...(from === undefined ? {} : { from }),
        to,
        startTime: runtime.recorder.now(),
      });
    } catch (error) {
      runtime.reportError(error);
    }
  };
}
