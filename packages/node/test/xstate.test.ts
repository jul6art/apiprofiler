import { createRequire } from 'node:module';
import type { WorkflowCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createActor, createMachine } from 'xstate';
import { XStateInstrumentation } from '../src/otel/xstate.ts';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { xstateInspector } from '../src/xstate.ts';
import { listen, waitForProfile } from './helpers.ts';

const order = createMachine({
  id: 'order',
  initial: 'cart',
  states: {
    cart: { on: { CHECKOUT: 'payment' } },
    payment: {
      initial: 'pending',
      states: { pending: { on: { PAID: 'done' } }, done: {} },
    },
  },
});

const storage = new MemoryStorage();
let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;

beforeAll(async () => {
  runtime = start({ storage, port: 7422 }) as Runtime;
  app = await listen((_request, response) => {
    const actor = createActor(order, { inspect: xstateInspector() }).start();
    actor.send({ type: 'CHECKOUT' });
    actor.send({ type: 'NOTHING' });
    actor.send({ type: 'PAID' });
    response.end(JSON.stringify(actor.getSnapshot().value));
  });
});

afterAll(async () => {
  await app.close();
  await runtime.stop();
});

describe('the workflow panel', () => {
  it('lists the transitions of the machines a request drives, not the events that change nothing', async () => {
    const response = await fetch(app.url);
    expect(await response.text()).toBe('{"payment":"done"}');
    const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
    const { transitions } = profile.collectors['workflow'] as WorkflowCollector;
    expect(transitions.map(({ machine, event, from, to }) => [machine, event, from, to])).toEqual([
      ['order', 'xstate.init', undefined, 'cart'],
      ['order', 'CHECKOUT', 'cart', 'payment.pending'],
      ['order', 'PAID', 'payment.pending', 'payment.done'],
    ]);
    expect(profile.summary.counts.transitions).toBe(3);
  });

  it("is given to every actor by the preload, next to the application's own inspector", () => {
    const xstate = { ...(createRequire(import.meta.url)('xstate') as Record<string, unknown>) };
    const [definition] = new XStateInstrumentation().getModuleDefinitions();
    definition?.patch?.(xstate);
    const seen: string[] = [];
    const create = xstate['createActor'] as typeof createActor;
    const actor = create(order, { inspect: (event) => seen.push(event.type) }).start();
    actor.send({ type: 'CHECKOUT' });
    expect(seen).toContain('@xstate.snapshot');
    expect(actor.getSnapshot().value).toEqual({ payment: 'pending' });
  });
});
