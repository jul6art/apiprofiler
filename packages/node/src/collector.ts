import type {
  ActiveProfile,
  CustomAlertInput,
  CustomCollectorSpec,
  CustomSummary,
  PanelSection,
  ProfileType,
} from '@apiprofiler/core';
import { BUILT_IN_PANELS } from '@apiprofiler/core';

/** A span as a custom collector sees it, when it has ended. */
export interface CollectorSpan {
  readonly name: string;
  /** `server`, `client`, `producer`, `consumer` or `internal`. */
  readonly kind: string;
  /** The instrumentation that made it: `@opentelemetry/instrumentation-pg`… */
  readonly scope: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly durationMs: number;
  readonly failed: boolean;
}

/** A profile as a custom collector sees it, when it opens or ends. */
export interface CollectorProfile {
  readonly token: string;
  readonly type: ProfileType;
  readonly route?: string;
}

/** What `setup()` is given: the means to record entries, now or when something happens. */
export interface CollectorApi<Entry> {
  /** Adds an entry to this collector's panel, in the current profile. */
  record(entry: Entry): void;
  /** Each span of a profile, when it ends (under the preload, or with an OpenTelemetry SDK). */
  onSpan(listener: (span: CollectorSpan, record: (entry: Entry) => void) => void): void;
  onProfileStart(
    listener: (profile: CollectorProfile, record: (entry: Entry) => void) => void,
  ): void;
  /** When a profile ends: what is recorded then still goes in. */
  onProfileEnd(listener: (profile: CollectorProfile, record: (entry: Entry) => void) => void): void;
}

/**
 * A collector of the application's own, in one file: where its entries come from (`setup`), its
 * panel described by data (`panel`), its figure for the toolbar and the list (`summarize`), and its
 * alerts (`diagnose`). The MCP server serves its panel as any other.
 */
export interface CollectorDefinition<Entry = unknown> {
  /** The panel's title; the collector's name otherwise. */
  readonly title?: string;
  /** One of the UI's icons: `db`, `cache`, `mail`, `events`, `user`…; another name, the custom one. */
  readonly icon?: string;
  /** Called once, when the profiler starts. May return what to do when it stops. */
  readonly setup?: (api: CollectorApi<Entry>) => void | (() => void);
  readonly panel?: readonly PanelSection[];
  readonly summarize?: (entries: readonly Entry[]) => CustomSummary | undefined;
  readonly diagnose?: (entries: readonly Entry[]) => readonly CustomAlertInput[] | undefined;
}

/** A collector made by `defineCollector()`, its entries' type left behind. */
export interface Collector {
  readonly definition: CollectorDefinition<unknown>;
}

/**
 * A custom collector, for the `collectors` option: `{ flags: defineCollector({ … }) }`. The type
 * of its entries checks `setup`, `summarize` and `diagnose` against each other.
 */
export function defineCollector<Entry = unknown>(
  definition: CollectorDefinition<Entry>,
): Collector {
  return { definition: definition as unknown as CollectorDefinition<unknown> };
}

const NAME = /^[a-z][a-zA-Z0-9-]{0,39}$/;
const RESERVED = new Set<string>(BUILT_IN_PANELS);

/** Why a collector cannot take this name; undefined when it can. */
export function invalidCollectorName(name: string): string | undefined {
  if (!NAME.test(name))
    return `the collector "${name}" is ignored: a name starts with a lowercase letter, then letters, digits or dashes, 40 at most.`;
  if (RESERVED.has(name))
    return `the collector "${name}" is ignored: a built-in panel has this name.`;
  return undefined;
}

type Listener<Event> = (event: Event, record: (entry: unknown) => void) => void;

/** The listeners of the custom collectors, which the runtime calls. */
export class CustomCollectors {
  readonly specs: readonly CustomCollectorSpec[];
  readonly #spans: { name: string; listener: Listener<CollectorSpan> }[] = [];
  readonly #starts: { name: string; listener: Listener<CollectorProfile> }[] = [];
  readonly #ends: { name: string; listener: Listener<CollectorProfile> }[] = [];
  readonly #definitions: ReadonlyMap<string, CollectorDefinition>;

  constructor(definitions: ReadonlyMap<string, CollectorDefinition>) {
    this.#definitions = definitions;
    this.specs = [...definitions].map(([name, definition]) => ({
      name,
      ...(definition.title === undefined ? {} : { title: definition.title }),
      ...(definition.icon === undefined ? {} : { icon: definition.icon }),
      ...(definition.panel === undefined ? {} : { panel: definition.panel }),
      ...(definition.summarize === undefined ? {} : { summarize: definition.summarize }),
      ...(definition.diagnose === undefined ? {} : { diagnose: definition.diagnose }),
    }));
  }

  get listensToSpans(): boolean {
    return this.#spans.length > 0;
  }

  /** Runs each `setup()`; returns what to run when the profiler stops. */
  setup(current: () => ActiveProfile | undefined, report: (error: unknown) => void): () => void {
    const disposers: (() => void)[] = [];
    for (const [name, definition] of this.#definitions) {
      if (definition.setup === undefined) continue;
      try {
        const dispose = definition.setup({
          record: (entry) => current()?.record(name, entry),
          onSpan: (listener) =>
            this.#spans.push({ name, listener: listener as Listener<CollectorSpan> }),
          onProfileStart: (listener) =>
            this.#starts.push({ name, listener: listener as Listener<CollectorProfile> }),
          onProfileEnd: (listener) =>
            this.#ends.push({ name, listener: listener as Listener<CollectorProfile> }),
        });
        if (typeof dispose === 'function') disposers.push(dispose);
      } catch (error) {
        report(error);
      }
    }
    return () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch (error) {
          report(error);
        }
      }
    };
  }

  spanEnded(profile: ActiveProfile, span: CollectorSpan, report: (error: unknown) => void): void {
    for (const { name, listener } of this.#spans) {
      try {
        listener(span, (entry) => profile.record(name, entry));
      } catch (error) {
        report(error);
      }
    }
  }

  profileStarted(profile: ActiveProfile, report: (error: unknown) => void): void {
    this.#notify(this.#starts, profile, report);
  }

  profileEnding(profile: ActiveProfile, report: (error: unknown) => void): void {
    this.#notify(this.#ends, profile, report);
  }

  #notify(
    listeners: readonly { name: string; listener: Listener<CollectorProfile> }[],
    profile: ActiveProfile,
    report: (error: unknown) => void,
  ): void {
    if (listeners.length === 0) return;
    const view: CollectorProfile = {
      token: profile.token,
      type: profile.type,
      ...(profile.route === undefined ? {} : { route: profile.route }),
    };
    for (const { name, listener } of listeners) {
      try {
        listener(view, (entry) => profile.record(name, entry));
      } catch (error) {
        report(error);
      }
    }
  }
}
