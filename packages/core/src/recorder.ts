import { performance } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import { captureBody, cookieNames, parseQuery } from './body.ts';
import type {
  CacheCallRecord,
  CacheCollector,
  CapturedBody,
  ConfigCollector,
  CpuCollector,
  CustomCollector,
  CustomSummary,
  DbCollector,
  DumpCollector,
  DumpRecord,
  EventLoopBlock,
  EventRecord,
  EventsCollector,
  ExceptionCollector,
  ExceptionRecord,
  GraphqlCollector,
  GraphqlOperation,
  GraphqlResolver,
  GuardDecision,
  HttpCallRecord,
  HttpClientCollector,
  LlmCall,
  LlmCollector,
  LogEntry,
  LogsCollector,
  MailRecord,
  MailsCollector,
  MessageRecord,
  MessagesCollector,
  MigrationsCollector,
  NotificationRecord,
  NotifierCollector,
  PanelSection,
  PerformanceCollector,
  QueryRecord,
  RealtimeCollector,
  RealtimeRecord,
  RenderRecord,
  RequestCollector,
  RouteEntry,
  RoutingCollector,
  SecurityCollector,
  SerializationRecord,
  SerializerCollector,
  SessionRecord,
  TranslationCollector,
  TranslationRecord,
  ValidationCollector,
  ValidationFailure,
  ViewsCollector,
  WorkflowCollector,
  WorkflowTransition,
} from './collectors.ts';
import type { Thresholds } from './diagnose.ts';
import { alertCodes, DEFAULT_THRESHOLDS, diagnose } from './diagnose.ts';
import { recognizeNotification } from './notifier.ts';
import type {
  Alert,
  AlertSeverity,
  AppInfo,
  AttributeValue,
  CodeLocation,
  CustomAlertCode,
  Profile,
  ProfileCounts,
  ProfileType,
  SpanRecord,
} from './profile.ts';
import { SCHEMA_VERSION } from './profile.ts';
import type { RedactOptions, Redactor } from './redact.ts';
import { createRedactor, REDACTED } from './redact.ts';
import type { SerializedValue } from './serialize.ts';
import { serialize } from './serialize.ts';
import { normalizeQuery, sensitiveParamPositions } from './sql.ts';
import type { ProfileStorage } from './storage.ts';
import { categoryTimes } from './timeline.ts';
import type { TokenGenerator } from './token.ts';
import { generateToken } from './token.ts';

/** How many entries one profile keeps per list; beyond, entries are counted as dropped. */
export interface Limits {
  readonly spans: number;
  readonly queries: number;
  readonly logs: number;
  readonly httpCalls: number;
  readonly exceptions: number;
  readonly dumps: number;
  readonly customEntries: number;
  readonly cacheCalls: number;
  readonly messages: number;
  readonly mails: number;
  readonly renders: number;
  readonly validationFailures: number;
  readonly graphqlOperations: number;
  readonly graphqlResolvers: number;
  readonly events: number;
  readonly guards: number;
  readonly llmCalls: number;
  readonly realtimeEvents: number;
  /** Bytes kept of a request or response body. */
  readonly bodyBytes: number;
  /** Characters kept of a span attribute. */
  readonly attributeLength: number;
}

export const DEFAULT_LIMITS: Limits = {
  spans: 5000,
  queries: 1000,
  logs: 1000,
  httpCalls: 500,
  exceptions: 100,
  dumps: 200,
  customEntries: 1000,
  cacheCalls: 1000,
  messages: 500,
  mails: 100,
  renders: 200,
  validationFailures: 20,
  graphqlOperations: 100,
  graphqlResolvers: 2000,
  events: 500,
  guards: 100,
  llmCalls: 200,
  realtimeEvents: 500,
  bodyBytes: 64 * 1024,
  attributeLength: 2000,
};

export interface RecorderOptions {
  readonly storage: ProfileStorage;
  readonly app: AppInfo;
  readonly redact?: RedactOptions;
  readonly thresholds?: Partial<Thresholds>;
  readonly limits?: Partial<Limits>;
  /** The migrations panel, the same for every profile of the process while it is not read again. */
  readonly migrations?: () => MigrationsCollector | undefined;
  /** The configuration panel, the same for every profile of the process. */
  readonly config?: () => ConfigCollector | undefined;
  /** Runs before a profile is written, off the request path: adds code snippets, for instance. */
  readonly beforeWrite?: (profile: MutableProfile) => Promise<void> | void;
  /** Profiles waiting to be written; beyond, their data is left out. */
  readonly maxPendingWrites?: number;
  /** How long a finished profile waits for its open spans, in milliseconds. */
  readonly settleTimeoutMs?: number;
  readonly generateToken?: TokenGenerator;
  /** The collectors of the application's own: their panel, summary and alerts. */
  readonly customCollectors?: readonly CustomCollectorSpec[];
  /** Called when a profile opens, and when it ends, while it still takes data. */
  readonly hooks?: {
    readonly opened?: (profile: ActiveProfile) => void;
    readonly ending?: (profile: ActiveProfile) => void;
  };
  /** Panels not to collect nor write: `graphql`, `cache`… The request and the timeline stay. */
  readonly disabledCollectors?: readonly string[];
  /** Monotonic clock in milliseconds. Defaults to `performance.now`. */
  readonly now?: () => number;
  /** Epoch time of `now() === 0`. Defaults to `performance.timeOrigin`. */
  readonly timeOrigin?: number;
  readonly onError?: (error: unknown) => void;
}

/** A profile while it is being finished; `beforeWrite` may change its collectors. */
export interface MutableProfile extends Omit<Profile, 'collectors'> {
  collectors: Record<string, unknown>;
}

export interface OpenOptions {
  readonly type: ProfileType;
  readonly name?: string;
  readonly traceId?: string | null;
  readonly parentToken?: string | null;
  /** Start on the monotonic clock; defaults to now. */
  readonly start?: number;
}

/** A call to a cache store; times on the monotonic clock. */
export interface CacheCallInput {
  readonly system: string;
  readonly operation: string;
  readonly statement?: string;
  readonly startTime: number;
  readonly durationMs: number;
  readonly spanId?: string;
  readonly error?: string;
  readonly hit?: boolean;
  readonly origin?: CodeLocation;
}

export interface MessageInput {
  readonly system: string;
  readonly operation: string;
  readonly destination?: string;
  readonly startTime: number;
  readonly durationMs: number;
  readonly spanId?: string;
  readonly error?: string;
}

export interface MailInput {
  readonly from?: string;
  readonly to?: readonly string[];
  readonly cc?: readonly string[];
  readonly bcc?: readonly string[];
  readonly subject?: string;
  readonly text?: string;
  readonly html?: string;
  readonly attachments?: readonly { readonly filename: string; readonly contentType?: string }[];
  readonly startTime: number;
  readonly durationMs: number;
  readonly messageId?: string;
  readonly error?: string;
}

export interface RenderInput {
  readonly template: string;
  readonly startTime: number;
  readonly durationMs?: number;
  readonly keys?: readonly string[];
  readonly error?: string;
}

export interface EventInput {
  readonly emitter: string;
  readonly event: string;
  readonly listeners: number;
  readonly startTime: number;
  readonly durationMs: number;
  readonly origin?: CodeLocation;
}

export interface GraphqlOperationInput {
  readonly type: string;
  readonly name?: string;
  readonly document?: string;
  readonly startTime: number;
  readonly durationMs: number;
  readonly errors?: readonly string[];
}

export interface GraphqlResolverInput {
  readonly field: string;
  readonly path: string;
  readonly returnType?: string;
  readonly startTime: number;
  readonly durationMs: number;
  readonly error?: string;
}

export interface WorkflowInput extends Omit<WorkflowTransition, 'start'> {
  readonly startTime: number;
}

export interface TranslationInput {
  readonly key: string;
  readonly namespace?: string;
  readonly locale?: string;
  readonly usedLocale?: string;
  readonly status: TranslationRecord['status'];
}

export interface SerializationInput extends Omit<SerializationRecord, 'start'> {
  readonly startTime: number;
}

export interface RealtimeInput extends Omit<RealtimeRecord, 'start'> {
  readonly startTime: number;
}

/** A kind of work, in a `Server-Timing` header. */
export interface ServerTimingPart {
  readonly name: string;
  readonly durationMs: number;
  readonly description: string;
}

/** An alert a custom collector raises; its code is prefixed with the collector's name. */
export interface CustomAlertInput {
  readonly code: string;
  readonly message: string;
  readonly severity?: AlertSeverity;
  readonly evidence?: Readonly<Record<string, unknown>>;
}

/**
 * A collector of the application's own, as the recorder needs it: its entries come from
 * `record()`; it describes its panel, summarizes and diagnoses them when the profile is built.
 */
export interface CustomCollectorSpec {
  readonly name: string;
  readonly title?: string;
  readonly icon?: string;
  readonly panel?: readonly PanelSection[];
  readonly summarize?: (entries: readonly unknown[]) => CustomSummary | undefined;
  readonly diagnose?: (entries: readonly unknown[]) => readonly CustomAlertInput[] | undefined;
}

/** A call to a language model; `request` is the parsed body, masked here. */
export interface LlmInput extends Omit<LlmCall, 'start' | 'request' | 'url' | 'answer'> {
  readonly url: string;
  readonly startTime: number;
  readonly request?: unknown;
  readonly answer?: string;
}

export interface GuardInput {
  readonly name: string;
  readonly decision: GuardDecision['decision'];
  readonly startTime: number;
  readonly durationMs: number;
  readonly error?: string;
}

export interface ValidationInput {
  readonly source: string;
  readonly location?: string;
  readonly errors: readonly {
    readonly path?: string;
    readonly message: string;
    readonly keyword?: string;
  }[];
}

export interface QueryInput {
  readonly system: string;
  readonly statement: string;
  readonly params?: readonly unknown[];
  readonly operation?: string;
  readonly database?: string;
  /** Start on the monotonic clock. */
  readonly startTime: number;
  readonly durationMs: number;
  readonly spanId?: string;
  readonly error?: string;
  readonly rows?: number;
  readonly origin?: CodeLocation;
}

export interface LogInput {
  readonly level: LogEntry['level'];
  readonly message: string;
  readonly source: string;
  readonly time?: number;
  readonly spanId?: string;
  readonly context?: readonly unknown[];
  readonly code?: string;
}

export interface HttpCallInput {
  readonly method: string;
  readonly url: string;
  readonly status?: number;
  readonly startTime: number;
  readonly durationMs: number;
  readonly spanId?: string;
  readonly error?: string;
  readonly profileToken?: string;
  readonly profileLink?: string;
}

export interface SpanInput {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly kind: SpanRecord['kind'];
  readonly category: SpanRecord['category'];
  readonly startTime: number;
  readonly durationMs: number;
  readonly status: SpanRecord['status'];
  readonly attributes?: Readonly<Record<string, unknown>>;
}

export interface RequestInput {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly httpVersion?: string;
  readonly ip?: string;
  /** The port the application received the request on, from its socket, never from a header. */
  readonly port?: number;
}

export interface ResponseInput {
  readonly status: number;
  readonly statusMessage?: string;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly aborted?: boolean;
}

/** Raw bytes of a body, as captured from the stream. */
export interface BodyInput {
  readonly contentType: string | undefined;
  readonly size: number;
  readonly chunks: readonly Uint8Array[];
}

type State = 'open' | 'ending' | 'closed';

/**
 * Opens profiles, gathers what the sources record into them, and writes them once finished.
 * Sources never throw into the application: the recorder reports its own errors to `onError`.
 */
export class Recorder {
  readonly redactor: Redactor;
  readonly limits: Limits;
  readonly thresholds: Thresholds;
  /** Panels turned off. */
  readonly disabled: ReadonlySet<string>;
  /** The collectors of the application's own, by name. */
  readonly custom: ReadonlyMap<string, CustomCollectorSpec>;
  readonly #options: RecorderOptions;
  readonly #now: () => number;
  readonly #timeOrigin: number;
  readonly #generateToken: TokenGenerator;
  readonly #active = new Set<ActiveProfile>();
  readonly #queue: MutableProfile[] = [];
  #writing: Promise<void> | undefined;
  #built = 0;
  readonly #statements = new Map<
    string,
    { readonly normalized: string; readonly sensitive: readonly number[] }
  >();

  constructor(options: RecorderOptions) {
    this.#options = options;
    this.redactor = createRedactor(options.redact);
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.thresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds };
    this.disabled = new Set(
      (options.disabledCollectors ?? []).filter(
        (name) => name !== 'request' && name !== 'performance',
      ),
    );
    this.custom = new Map(
      (options.customCollectors ?? [])
        .filter((spec) => !this.disabled.has(spec.name))
        .map((spec) => [spec.name, spec]),
    );
    this.#now = options.now ?? (() => performance.now());
    this.#timeOrigin = options.timeOrigin ?? performance.timeOrigin;
    this.#generateToken = options.generateToken ?? generateToken;
  }

  get storage(): ProfileStorage {
    return this.#options.storage;
  }

  /** The monotonic clock of the recorder, in milliseconds. */
  now(): number {
    return this.#now();
  }

  /** Epoch milliseconds of a time of the monotonic clock. */
  toEpoch(time: number): number {
    return this.#timeOrigin + time;
  }

  /** Monotonic time of an epoch time in milliseconds. */
  fromEpoch(epochMs: number): number {
    return epochMs - this.#timeOrigin;
  }

  /** Profiles that are open, or finished and waiting for their spans. */
  get active(): ReadonlySet<ActiveProfile> {
    return this.#active;
  }

  open(options: OpenOptions): ActiveProfile {
    const profile = new ActiveProfile(
      this,
      this.#generateToken(),
      options,
      options.start ?? this.#now(),
    );
    this.#active.add(profile);
    const opened = this.#options.hooks?.opened;
    if (opened !== undefined) this.#guard(() => opened(profile));
    return profile;
  }

  /** Runs the hook of a profile that ends, while it still takes data. */
  ending(profile: ActiveProfile): void {
    const ending = this.#options.hooks?.ending;
    if (ending !== undefined) this.#guard(() => ending(profile));
  }

  /** Waits until every finished profile is written. */
  async flush(): Promise<void> {
    while (this.#writing !== undefined) await this.#writing;
  }

  /**
   * Finishes every open profile and writes everything synchronously: the process is about to
   * die. Profiles whose storage cannot write synchronously are lost.
   */
  finishAllSync(): void {
    for (const profile of [...this.#active]) profile.finalizeNow();
    const writeSync = this.#options.storage.writeSync?.bind(this.#options.storage);
    if (writeSync === undefined) return;
    for (const profile of this.#queue.splice(0)) {
      this.#guard(() => writeSync(profile));
    }
  }

  /** @internal */
  reportError(error: unknown): void {
    try {
      this.#options.onError?.(error);
    } catch {
      // The error handler itself failed: nothing more can be done without risking the app.
    }
  }

  /** @internal */
  appInfo(framework: { name: string; version: string } | undefined): AppInfo {
    const app = this.#options.app;
    return framework === undefined || app.framework !== undefined ? app : { ...app, framework };
  }

  /**
   * The normalized form of a statement and the positions of its sensitive parameters, kept
   * per statement: the same queries come back on every request. @internal
   */
  statementShape(statement: string): {
    readonly normalized: string;
    readonly sensitive: readonly number[];
  } {
    let shape = this.#statements.get(statement);
    if (shape === undefined) {
      shape = {
        normalized: normalizeQuery(statement),
        sensitive: sensitiveParamPositions(statement, this.redactor.isSensitiveKey),
      };
      if (this.#statements.size >= 2000) this.#statements.clear();
      this.#statements.set(statement, shape);
    }
    return shape;
  }

  /** Counts the profiles built by this recorder, this one included. @internal */
  countBuilt(): number {
    return ++this.#built;
  }

  /** @internal */
  forget(profile: ActiveProfile): void {
    this.#active.delete(profile);
  }

  /** @internal */
  /** The migrations panel of the process, when its database was read. */
  migrations(): MigrationsCollector | undefined {
    return this.#options.migrations?.();
  }

  config(): ConfigCollector | undefined {
    return this.#guard(() => this.#options.config?.());
  }

  /** @internal */
  enqueue(profile: MutableProfile): void {
    const maxPending = this.#options.maxPendingWrites ?? 100;
    if (this.#queue.length >= maxPending) {
      stripData(profile, `${this.#queue.length} profiles were waiting to be written`);
    }
    this.#queue.push(profile);
    this.#writing ??= this.#drain().finally(() => {
      this.#writing = undefined;
    });
  }

  get settleTimeoutMs(): number {
    return this.#options.settleTimeoutMs ?? 1000;
  }

  async #drain(): Promise<void> {
    // Let the response go out first: nothing is written on the request path.
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (let profile = this.#queue.shift(); profile !== undefined; profile = this.#queue.shift()) {
      try {
        await this.#options.beforeWrite?.(profile);
      } catch (error) {
        this.reportError(error);
      }
      try {
        await this.#options.storage.write(profile as Profile);
      } catch (error) {
        this.reportError(error);
      }
    }
  }

  #guard<T>(callback: () => T): T | undefined {
    try {
      return callback();
    } catch (error) {
      this.reportError(error);
      return undefined;
    }
  }

  /** Runs code of the application's (a custom collector's): its errors are reported, not thrown. */
  guarded<T>(callback: () => T): T | undefined {
    return this.#guard(callback);
  }
}

/** A profile being recorded. Every method is safe to call after the profile is closed. */
export class ActiveProfile {
  readonly token: string;
  readonly type: ProfileType;
  readonly startTime: number;
  traceId: string | null;
  parentToken: string | null;
  /** The profile of the redirect that sent the client to this request. */
  redirectedFrom: string | undefined;
  name: string | undefined;
  route: string | undefined;
  handler: string | undefined;
  framework: { name: string; version: string } | undefined;
  /** The application's route table, when an adapter knows it. */
  routes: readonly RouteEntry[] | undefined;
  /** Exit code of a command profile. */
  exitCode: number | undefined;
  #user: Pick<SecurityCollector, 'label' | 'roles' | 'user'> | undefined;
  #session: SessionRecord | undefined;
  readonly #guards: GuardDecision[] = [];
  readonly #strategies: string[] = [];

  readonly #recorder: Recorder;
  #state: State = 'open';
  #endTime: number | undefined;
  #openSpans = 0;
  #settleTimer: NodeJS.Timeout | undefined;
  #profilerTime = 0;
  #timing = true;
  readonly #heapUsedStart: number;
  #request: Omit<RequestCollector, 'response'> | undefined;
  #response: RequestCollector['response'];
  #params: Record<string, string> | undefined;
  /** The spans, their attributes copied when the profile is built, after the response. */
  readonly #spans: (SpanRecord & { readonly source?: Readonly<Record<string, unknown>> })[] = [];
  readonly #queries: QueryRecord[] = [];
  readonly #logs: LogEntry[] = [];
  readonly #calls: HttpCallRecord[] = [];
  readonly #errors: ExceptionRecord[] = [];
  readonly #dumps: DumpRecord[] = [];
  readonly #cacheCalls: CacheCallRecord[] = [];
  readonly #messages: MessageRecord[] = [];
  readonly #mails: MailRecord[] = [];
  readonly #renders: RenderRecord[] = [];
  readonly #graphqlOperations: GraphqlOperation[] = [];
  readonly #events: EventRecord[] = [];
  readonly #llmCalls: LlmCall[] = [];
  #cpu: CpuCollector | undefined;
  readonly #realtime: RealtimeRecord[] = [];
  readonly #serializations: SerializationRecord[] = [];
  readonly #transitions: WorkflowTransition[] = [];
  readonly #translations = new Map<string, TranslationRecord>();
  readonly #graphqlResolvers: GraphqlResolver[] = [];
  readonly #validation: ValidationFailure[] = [];
  readonly #blocks: EventLoopBlock[] = [];
  readonly #custom = new Map<string, unknown[]>();
  readonly #seenErrors = new WeakSet<object>();
  readonly #seenErrorKeys = new Set<string>();
  readonly #dropped: Record<string, number> = {};
  #maxDelay = 0;

  /** @internal */
  constructor(recorder: Recorder, token: string, options: OpenOptions, startTime: number) {
    this.#recorder = recorder;
    this.token = token;
    this.type = options.type;
    this.name = options.name;
    this.traceId = options.traceId ?? null;
    this.parentToken = options.parentToken ?? null;
    this.startTime = startTime;
    this.#heapUsedStart = heapUsed();
  }

  get state(): State {
    return this.#state;
  }

  get isOpen(): boolean {
    return this.#state === 'open';
  }

  /** Milliseconds from the start of the profile to a time of the monotonic clock. */
  offset(time: number = this.#recorder.now()): number {
    return time - this.startTime;
  }

  setRequest(input: RequestInput): void {
    this.#record(() => {
      const redactor = this.#recorder.redactor;
      const url = redactor.redactUrl(input.url);
      const queryStart = input.url.indexOf('?');
      const path = queryStart === -1 ? input.url : input.url.slice(0, queryStart);
      const query = queryStart === -1 ? {} : parseQuery(input.url.slice(queryStart + 1));
      this.#request = {
        method: input.method,
        url,
        path,
        query: redactor.redactValue(query) as Record<string, unknown>,
        headers: redactor.redactHeaders(input.headers),
        cookies: cookieNames(input.headers['cookie']),
        ...(input.httpVersion === undefined ? {} : { httpVersion: input.httpVersion }),
        ...(input.ip === undefined ? {} : { ip: input.ip }),
        ...(input.port === undefined ? {} : { port: input.port }),
      };
    });
  }

  setRequestBody(body: BodyInput | undefined, enabled = true): void {
    this.#record(() => {
      if (this.#request === undefined || body === undefined) return;
      this.#request = { ...this.#request, body: this.#body(body, enabled) };
    });
  }

  setResponse(input: ResponseInput, body?: BodyInput, captureBody = true): void {
    this.#record(() => {
      const captured = body === undefined ? undefined : this.#body(body, captureBody);
      this.#response = {
        status: input.status,
        ...(input.statusMessage === undefined ? {} : { statusMessage: input.statusMessage }),
        headers: this.#recorder.redactor.redactHeaders(input.headers),
        ...(captured === undefined ? {} : { body: captured }),
        ...(input.aborted === true ? { aborted: true } : {}),
      };
    });
  }

  /** The user the request was made as: a short label, the roles, the object redacted. */
  /**
   * The session as the request left it: its own values, but its id, the cookie's settings and the
   * methods. Values under sensitive keys are masked.
   */
  setSession(session: unknown): void {
    this.#record(() => {
      if (typeof session !== 'object' || session === null) return;
      const entries = Object.entries(session).filter(
        ([key, value]) =>
          !SESSION_INTERNALS.has(key) && !key.startsWith('__') && typeof value !== 'function',
      );
      this.#session = {
        keys: entries.map(([key]) => key).slice(0, 200),
        data: serialize(Object.fromEntries(entries), {
          isSensitiveKey: this.#recorder.redactor.isSensitiveKey,
          maxDepth: 4,
        }),
      };
    });
  }

  setUser(user: unknown): void {
    this.#record(() => {
      if (user === undefined || user === null || user === false) return;
      const fields = typeof user === 'object' ? (user as Record<string, unknown>) : {};
      const named = ['username', 'email', 'name', 'login', 'sub', 'id']
        .map((key) => fields[key])
        .find((value) => typeof value === 'string' || typeof value === 'number');
      const label = String(named ?? (typeof user === 'object' ? 'user' : user)).slice(0, 120);
      const rawRoles =
        fields['roles'] ?? fields['role'] ?? fields['scope'] ?? fields['permissions'];
      const roles = (
        Array.isArray(rawRoles)
          ? rawRoles
          : typeof rawRoles === 'string'
            ? rawRoles.split(/[\s,]+/)
            : []
      )
        .filter((role): role is string => typeof role === 'string' && role !== '')
        .slice(0, 50);
      this.#user = {
        label,
        roles,
        user: serialize(user, {
          isSensitiveKey: this.#recorder.redactor.isSensitiveKey,
          maxDepth: 4,
        }),
      };
    });
  }

  /**
   * A call to a language model. Its request and its answer, given only when bodies are captured,
   * are masked and cut at the body limit.
   */
  addLlmCall(input: LlmInput): void {
    this.#record(() => {
      if (!this.#hasRoom('llm', this.#llmCalls.length, this.#recorder.limits.llmCalls)) return;
      const { startTime, request, answer, url, ...rest } = input;
      const redactor = this.#recorder.redactor;
      const limit = this.#recorder.limits.bodyBytes;
      this.#llmCalls.push({
        ...rest,
        url: redactor.redactUrl(url),
        start: this.offset(startTime),
        ...(request === undefined
          ? {}
          : {
              request: serialize(redactor.redactValue(request), {
                isSensitiveKey: redactor.isSensitiveKey,
                maxDepth: 8,
                maxString: limit,
              }),
            }),
        ...(answer === undefined ? {} : { answer: answer.slice(0, limit) }),
        ...(answer !== undefined && answer.length > limit ? { truncated: true } : {}),
      });
    });
  }

  /** The CPU profile of the request, or why there is none. */
  setCpuProfile(cpu: CpuCollector): void {
    this.#record(() => {
      this.#cpu = cpu;
    });
  }

  /** A transition of a state machine. */
  addTransition(input: WorkflowInput): void {
    this.#record(() => {
      if (!this.#hasRoom('workflow', this.#transitions.length, 500)) return;
      const { startTime, ...rest } = input;
      this.#transitions.push({ ...rest, start: this.offset(startTime) });
    });
  }

  /** A translation key used: counted once per key, locale and outcome. */
  addTranslation(input: TranslationInput): void {
    this.#record(() => {
      const id = `${input.status} ${input.locale ?? ''} ${input.namespace ?? ''} ${input.key}`;
      const known = this.#translations.get(id);
      if (known !== undefined) {
        this.#translations.set(id, { ...known, count: known.count + 1 });
        return;
      }
      if (!this.#hasRoom('translation', this.#translations.size, 1000)) return;
      this.#translations.set(id, {
        key: input.key.slice(0, 300),
        ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
        ...(input.locale === undefined ? {} : { locale: input.locale }),
        ...(input.usedLocale === undefined ? {} : { usedLocale: input.usedLocale }),
        status: input.status,
        count: 1,
        start: this.offset(),
      });
    });
  }

  /** The serialization of the response; a few per profile at most. */
  addSerialization(input: SerializationInput): void {
    this.#record(() => {
      if (!this.#hasRoom('serializer', this.#serializations.length, 20)) return;
      const { startTime, ...rest } = input;
      this.#serializations.push({ ...rest, start: this.offset(startTime) });
    });
  }

  /** A message of a realtime connection, received or sent. */
  addRealtimeEvent(input: RealtimeInput): void {
    this.#record(() => {
      const limit = this.#recorder.limits.realtimeEvents;
      if (!this.#hasRoom('realtime', this.#realtime.length, limit)) return;
      const { startTime, ...rest } = input;
      this.#realtime.push({ ...rest, start: this.offset(startTime) });
    });
  }

  /** What a guard decided, in the order the guards ran. */
  addGuardDecision(input: GuardInput): void {
    this.#record(() => {
      if (!this.#hasRoom('security', this.#guards.length, this.#recorder.limits.guards)) return;
      this.#guards.push({
        name: input.name.slice(0, 200),
        decision: input.decision,
        start: this.offset(input.startTime),
        durationMs: input.durationMs,
        ...(input.error === undefined ? {} : { error: input.error.slice(0, 1000) }),
      });
    });
  }

  /** An authentication strategy the request was tried with: passport's `jwt`. */
  addAuthStrategy(name: string): void {
    this.#record(() => {
      if (this.#recorder.disabled.has('security')) return;
      if (this.#strategies.includes(name) || this.#strategies.length >= 20) return;
      this.#strategies.push(name.slice(0, 100));
    });
  }

  /** The route matched by the framework, its handler and its parameters. */
  setRoute(route: string | undefined, handler?: string, params?: Record<string, string>): void {
    this.#record(() => {
      if (route !== undefined) this.route = route;
      if (handler !== undefined) this.handler = handler;
      if (params !== undefined) {
        this.#params = this.#recorder.redactor.redactValue(params) as Record<string, string>;
      }
    });
  }

  addQuery(input: QueryInput): void {
    this.#record(() => {
      if (!this.#hasRoom('db', this.#queries.length, this.#recorder.limits.queries)) return;
      const redactor = this.#recorder.redactor;
      const shape = this.#recorder.statementShape(input.statement);
      const params =
        input.params === undefined
          ? undefined
          : input.params.map((value, index) =>
              shape.sensitive.includes(index) ? REDACTED : toJsonValue(value, redactor),
            );
      this.#queries.push({
        id: this.#queries.length + 1,
        system: input.system,
        statement: input.statement,
        normalized: shape.normalized,
        ...(params === undefined ? {} : { params }),
        ...(input.operation === undefined ? {} : { operation: input.operation }),
        ...(input.database === undefined ? {} : { database: input.database }),
        start: this.offset(input.startTime),
        durationMs: input.durationMs,
        ...(input.spanId === undefined ? {} : { spanId: input.spanId }),
        ...(input.error === undefined ? {} : { error: input.error }),
        ...(input.rows === undefined ? {} : { rows: input.rows }),
        ...(input.origin === undefined ? {} : { origin: input.origin }),
      });
    });
  }

  addLog(input: LogInput): void {
    this.#record(() => {
      if (!this.#hasRoom('logs', this.#logs.length, this.#recorder.limits.logs)) return;
      const redactor = this.#recorder.redactor;
      const context: SerializedValue[] | undefined = input.context?.map((value) =>
        serialize(value, { isSensitiveKey: redactor.isSensitiveKey, maxDepth: 4 }),
      );
      this.#logs.push({
        level: input.level,
        message: input.message,
        source: input.source,
        start: this.offset(input.time),
        ...(input.spanId === undefined ? {} : { spanId: input.spanId }),
        ...(context === undefined || context.length === 0 ? {} : { context }),
        ...(input.code === undefined ? {} : { code: input.code }),
      });
    });
  }

  addHttpCall(input: HttpCallInput): void {
    this.#record(() => {
      if (!this.#hasRoom('httpClient', this.#calls.length, this.#recorder.limits.httpCalls)) return;
      this.#calls.push({
        method: input.method,
        url: this.#recorder.redactor.redactUrl(input.url),
        ...(input.status === undefined ? {} : { status: input.status }),
        start: this.offset(input.startTime),
        durationMs: input.durationMs,
        ...(input.spanId === undefined ? {} : { spanId: input.spanId }),
        ...(input.error === undefined ? {} : { error: input.error }),
        ...(input.profileToken === undefined ? {} : { profileToken: input.profileToken }),
        ...(input.profileLink === undefined ? {} : { profileLink: input.profileLink }),
      });
    });
  }

  /**
   * Records an error once per profile: the same error object, or the same error seen twice
   * (by an adapter, then as the exception event of a span), is kept once.
   */
  addException(
    record: Omit<ExceptionRecord, 'start'> & { readonly time?: number },
    error?: unknown,
  ): void {
    this.#record(() => {
      if (error !== undefined && typeof error === 'object' && error !== null) {
        if (this.#seenErrors.has(error)) return;
        this.#seenErrors.add(error);
      }
      // Without the name: a value thrown that is not an Error is named after its type by an
      // adapter, and Error by OpenTelemetry's exception event.
      const frame = record.frames[0];
      const key = `${record.message} @ ${frame?.file ?? ''}:${frame?.line ?? ''}`;
      if (this.#seenErrorKeys.has(key)) return;
      this.#seenErrorKeys.add(key);
      if (!this.#hasRoom('exception', this.#errors.length, this.#recorder.limits.exceptions))
        return;
      const { time, ...rest } = record;
      this.#errors.push({ ...rest, start: this.offset(time) });
    });
  }

  addCacheCall(input: CacheCallInput): void {
    this.#record(() => {
      if (!this.#hasRoom('cache', this.#cacheCalls.length, this.#recorder.limits.cacheCalls))
        return;
      this.#cacheCalls.push({
        system: input.system,
        operation: input.operation,
        ...(input.statement === undefined ? {} : { statement: truncate(input.statement, 2000) }),
        start: this.offset(input.startTime),
        durationMs: input.durationMs,
        ...(input.spanId === undefined ? {} : { spanId: input.spanId }),
        ...(input.error === undefined ? {} : { error: input.error }),
        ...(input.hit === undefined ? {} : { hit: input.hit }),
        ...(input.origin === undefined ? {} : { origin: input.origin }),
      });
    });
  }

  addMessage(input: MessageInput): void {
    this.#record(() => {
      if (!this.#hasRoom('messages', this.#messages.length, this.#recorder.limits.messages)) return;
      this.#messages.push({
        system: input.system,
        operation: input.operation,
        ...(input.destination === undefined ? {} : { destination: input.destination }),
        start: this.offset(input.startTime),
        durationMs: input.durationMs,
        ...(input.spanId === undefined ? {} : { spanId: input.spanId }),
        ...(input.error === undefined ? {} : { error: input.error }),
      });
    });
  }

  /** An e-mail sent: its addresses and subject, its text and HTML cut to the body limit. */
  addMail(input: MailInput): void {
    this.#record(() => {
      if (!this.#hasRoom('mails', this.#mails.length, this.#recorder.limits.mails)) return;
      const limit = this.#recorder.limits.bodyBytes;
      this.#mails.push({
        ...(input.from === undefined ? {} : { from: input.from }),
        to: input.to ?? [],
        cc: input.cc ?? [],
        bcc: input.bcc ?? [],
        ...(input.subject === undefined ? {} : { subject: input.subject }),
        ...(input.text === undefined ? {} : { text: truncate(input.text, limit) }),
        ...(input.html === undefined ? {} : { html: truncate(input.html, limit) }),
        attachments: input.attachments ?? [],
        start: this.offset(input.startTime),
        durationMs: input.durationMs,
        ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
        ...(input.error === undefined ? {} : { error: input.error }),
      });
    });
  }

  addEvent(input: EventInput): void {
    this.#record(() => {
      if (!this.#hasRoom('events', this.#events.length, this.#recorder.limits.events)) return;
      this.#events.push({
        emitter: input.emitter,
        event: input.event,
        listeners: input.listeners,
        start: this.offset(input.startTime),
        durationMs: input.durationMs,
        ...(input.origin === undefined ? {} : { origin: input.origin }),
      });
    });
  }

  addGraphqlOperation(input: GraphqlOperationInput): void {
    this.#record(() => {
      const limit = this.#recorder.limits.graphqlOperations;
      if (!this.#hasRoom('graphql', this.#graphqlOperations.length, limit)) return;
      this.#graphqlOperations.push({
        type: input.type,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.document === undefined ? {} : { document: truncate(input.document, 10_000) }),
        start: this.offset(input.startTime),
        durationMs: input.durationMs,
        errors: (input.errors ?? []).slice(0, 20),
      });
    });
  }

  addGraphqlResolver(input: GraphqlResolverInput): void {
    this.#record(() => {
      const limit = this.#recorder.limits.graphqlResolvers;
      if (!this.#hasRoom('graphql', this.#graphqlResolvers.length, limit)) return;
      this.#graphqlResolvers.push({
        field: input.field,
        path: input.path,
        ...(input.returnType === undefined ? {} : { returnType: input.returnType }),
        start: this.offset(input.startTime),
        durationMs: input.durationMs,
        ...(input.error === undefined ? {} : { error: input.error }),
      });
    });
  }

  addRender(input: RenderInput): void {
    this.#record(() => {
      if (!this.#hasRoom('views', this.#renders.length, this.#recorder.limits.renders)) return;
      this.#renders.push({
        template: input.template,
        start: this.offset(input.startTime),
        ...(input.durationMs === undefined ? {} : { durationMs: input.durationMs }),
        keys: input.keys ?? [],
        ...(input.error === undefined ? {} : { error: input.error }),
      });
    });
  }

  /** An input the framework refused, with the schema's errors. */
  addValidationFailure(input: ValidationInput): void {
    this.#record(() => {
      if (this.#validation.length >= this.#recorder.limits.validationFailures) return;
      this.#validation.push({
        source: input.source,
        ...(input.location === undefined ? {} : { location: input.location }),
        errors: input.errors.slice(0, 100),
        start: this.offset(),
      });
    });
  }

  addDump(value: unknown, origin?: CodeLocation, label?: string): void {
    this.#record(() => {
      if (!this.#hasRoom('dump', this.#dumps.length, this.#recorder.limits.dumps)) return;
      this.#dumps.push({
        value: serialize(value, { isSensitiveKey: this.#recorder.redactor.isSensitiveKey }),
        start: this.offset(),
        ...(origin === undefined ? {} : { origin }),
        ...(label === undefined ? {} : { label }),
      });
    });
  }

  addSpan(input: SpanInput): void {
    this.#record(() => {
      if (!this.#hasRoom('spans', this.#spans.length, this.#recorder.limits.spans)) return;
      this.#spans.push({
        id: input.id,
        parentId: input.parentId,
        name: input.name,
        kind: input.kind,
        category: input.category,
        start: this.offset(input.startTime),
        duration: input.durationMs,
        status: input.status,
        ...(input.attributes === undefined ? {} : { source: input.attributes }),
      });
    });
  }

  /** Adds an entry to a custom collector. */
  record(collector: string, entry: unknown): void {
    this.#record(() => {
      let entries = this.#custom.get(collector);
      if (entries === undefined) {
        entries = [];
        this.#custom.set(collector, entries);
      }
      if (!this.#hasRoom(collector, entries.length, this.#recorder.limits.customEntries)) return;
      entries.push(toJsonValue(entry, this.#recorder.redactor));
    });
  }

  addEventLoopDelay(block: {
    start: number;
    durationMs: number;
    openSpans: readonly string[];
  }): void {
    this.#record(() => {
      this.#maxDelay = Math.max(this.#maxDelay, block.durationMs);
      if (block.durationMs < this.#recorder.thresholds.eventLoopBlockMs) return;
      if (this.#blocks.length >= 100) return;
      this.#blocks.push({ ...block, start: this.offset(block.start) });
    });
  }

  /** Time spent by the profiler for this profile, in milliseconds. */
  addProfilerTime(ms: number): void {
    if (this.#timing) this.#profilerTime += ms;
  }

  /** What is recorded from now on happens after the response is sent: it is not overhead. */
  stopTiming(): void {
    this.#timing = false;
  }

  /**
   * The time spent so far, in all and by kind, for a `Server-Timing` header: what has ended by
   * the time the response's headers go.
   */
  timings(): { readonly totalMs: number; readonly parts: readonly ServerTimingPart[] } {
    const part = (
      name: string,
      [one, many]: readonly [string, string],
      durations: readonly number[],
    ): ServerTimingPart | undefined =>
      durations.length === 0
        ? undefined
        : {
            name,
            durationMs: sum([...durations]),
            description: `${durations.length} ${durations.length === 1 ? one : many}`,
          };
    return {
      totalMs: this.#recorder.now() - this.startTime,
      parts: [
        part(
          'db',
          ['query', 'queries'],
          this.#queries.map((query) => query.durationMs),
        ),
        part(
          'http',
          ['call', 'calls'],
          this.#calls.map((call) => call.durationMs),
        ),
        part(
          'cache',
          ['command', 'commands'],
          this.#cacheCalls.map((call) => call.durationMs),
        ),
        part(
          'llm',
          ['call', 'calls'],
          this.#llmCalls.map((call) => call.durationMs),
        ),
      ].filter((entry): entry is ServerTimingPart => entry !== undefined),
    };
  }

  /** A span of this profile started: the profile waits for it before it is written. */
  spanStarted(): void {
    if (this.#state !== 'closed') this.#openSpans++;
  }

  spanEnded(): void {
    if (this.#state === 'closed') return;
    this.#openSpans = Math.max(0, this.#openSpans - 1);
    if (this.#state === 'ending' && this.#openSpans === 0) this.finalizeNow();
  }

  /**
   * Ends the profile. It is written once its open spans have ended, or after the settle
   * timeout, whichever comes first.
   */
  end(endTime: number = this.#recorder.now()): void {
    if (this.#state !== 'open') return;
    this.#endTime = endTime;
    this.#state = 'ending';
    if (this.#openSpans === 0) {
      this.finalizeNow();
      return;
    }
    this.#settleTimer = setTimeout(() => this.finalizeNow(), this.#recorder.settleTimeoutMs);
    this.#settleTimer.unref?.();
  }

  /** Closes the profile now and hands it to the writer. */
  finalizeNow(): void {
    if (this.#state === 'closed') return;
    this.#endTime ??= this.#recorder.now();
    // The custom collectors' last word: what they record now still goes in.
    this.#recorder.ending(this);
    this.#state = 'closed';
    if (this.#settleTimer !== undefined) clearTimeout(this.#settleTimer);
    this.#recorder.forget(this);
    try {
      this.#recorder.enqueue(this.#build());
    } catch (error) {
      this.#recorder.reportError(error);
    }
  }

  #build(): MutableProfile {
    const endTime = this.#endTime ?? this.#recorder.now();
    const durationMs = Math.max(0, endTime - this.startTime);
    const spans: SpanRecord[] = this.#spans
      .map(({ source, ...span }) => {
        const attributes = this.#attributes(source);
        return attributes === undefined ? span : { ...span, attributes };
      })
      .sort((a, b) => a.start - b.start);

    const collectors: Record<string, unknown> = {};
    if (this.#request !== undefined) {
      const request: RequestCollector = {
        ...this.#request,
        ...(this.route === undefined ? {} : { route: this.route }),
        ...(this.handler === undefined ? {} : { handler: this.handler }),
        ...(this.#params === undefined ? {} : { params: this.#params }),
        ...(this.#response === undefined ? {} : { response: this.#response }),
        ...(this.#session === undefined ? {} : { session: this.#session }),
      };
      collectors['request'] = request;
    }
    const performanceData: PerformanceCollector = {
      memory: { heapUsedStart: this.#heapUsedStart, heapUsedEnd: heapUsed(), rss: rss() },
      eventLoop: { maxDelayMs: this.#maxDelay, blocks: this.#blocks },
      profilerTimeMs: this.#profilerTime,
      categories: categoryTimes(spans),
    };
    collectors['performance'] = performanceData;
    const exception: ExceptionCollector = withDropped(
      { errors: this.#errors },
      this.#dropped['exception'],
    );
    const logs: LogsCollector = withDropped({ entries: this.#logs }, this.#dropped['logs']);
    const db: DbCollector = withDropped({ queries: this.#queries }, this.#dropped['db']);
    const httpClient: HttpClientCollector = withDropped(
      { calls: this.#calls },
      this.#dropped['httpClient'],
    );
    const dump: DumpCollector = withDropped({ dumps: this.#dumps }, this.#dropped['dump']);
    collectors['exception'] = exception;
    collectors['logs'] = logs;
    collectors['db'] = db;
    collectors['httpClient'] = httpClient;
    collectors['dump'] = dump;
    // The newer panels are written only when they have something to show.
    if (this.#cacheCalls.length > 0) {
      const cache: CacheCollector = withDropped(
        { calls: this.#cacheCalls },
        this.#dropped['cache'],
      );
      collectors['cache'] = cache;
    }
    if (this.#messages.length > 0) {
      const messages: MessagesCollector = withDropped(
        { messages: this.#messages },
        this.#dropped['messages'],
      );
      collectors['messages'] = messages;
    }
    if (this.#mails.length > 0) {
      const mails: MailsCollector = withDropped({ mails: this.#mails }, this.#dropped['mails']);
      collectors['mails'] = mails;
    }
    if (this.#renders.length > 0) {
      const views: ViewsCollector = withDropped({ renders: this.#renders }, this.#dropped['views']);
      collectors['views'] = views;
    }
    if (this.#graphqlOperations.length > 0 || this.#graphqlResolvers.length > 0) {
      const graphql: GraphqlCollector = withDropped(
        { operations: this.#graphqlOperations, resolvers: this.#graphqlResolvers },
        this.#dropped['graphql'],
      );
      collectors['graphql'] = graphql;
    }
    // Notifications: the outgoing calls to the API of a provider of SMS, chat, push or e-mail.
    const notifications: NotificationRecord[] = [];
    if (!this.#recorder.disabled.has('notifier')) {
      for (const call of this.#calls) {
        const known = recognizeNotification(call.method, call.url);
        if (known === undefined) continue;
        notifications.push({
          ...known,
          method: call.method,
          url: call.url,
          ...(call.status === undefined ? {} : { status: call.status }),
          start: call.start,
          durationMs: call.durationMs,
          ...(call.error === undefined ? {} : { error: call.error }),
          ...(call.spanId === undefined ? {} : { spanId: call.spanId }),
        });
      }
    }
    if (notifications.length > 0) {
      const notifier: NotifierCollector = { notifications };
      collectors['notifier'] = notifier;
    }
    if (this.#transitions.length > 0) {
      const workflow: WorkflowCollector = withDropped(
        { transitions: this.#transitions },
        this.#dropped['workflow'],
      );
      collectors['workflow'] = workflow;
    }
    const translations = [...this.#translations.values()];
    if (translations.length > 0) {
      const order = { missing: 0, fallback: 1, found: 2 };
      const locales = new Map<string, number>();
      for (const message of translations) {
        if (message.locale !== undefined)
          locales.set(message.locale, (locales.get(message.locale) ?? 0) + message.count);
      }
      const [locale] = [...locales].sort((a, b) => b[1] - a[1])[0] ?? [];
      const translation: TranslationCollector = withDropped(
        {
          ...(locale === undefined ? {} : { locale }),
          messages: translations.sort(
            (a, b) => order[a.status] - order[b.status] || a.key.localeCompare(b.key),
          ),
        },
        this.#dropped['translation'],
      );
      collectors['translation'] = translation;
    }
    if (this.#serializations.length > 0) {
      const serializer: SerializerCollector = { serializations: this.#serializations };
      collectors['serializer'] = serializer;
    }
    if (this.#realtime.length > 0) {
      const realtime: RealtimeCollector = withDropped(
        { events: this.#realtime },
        this.#dropped['realtime'],
      );
      collectors['realtime'] = realtime;
    }
    if (this.#llmCalls.length > 0) {
      const llm: LlmCollector = withDropped({ calls: this.#llmCalls }, this.#dropped['llm']);
      collectors['llm'] = llm;
    }
    if (this.#cpu !== undefined) collectors['cpu'] = this.#cpu;
    if (this.#events.length > 0) {
      const events: EventsCollector = withDropped(
        { events: this.#events },
        this.#dropped['events'],
      );
      collectors['events'] = events;
    }
    if (this.#validation.length > 0) {
      const validation: ValidationCollector = { failures: this.#validation };
      collectors['validation'] = validation;
    }
    const migrations = this.#recorder.guarded(() => this.#recorder.migrations());
    if (migrations !== undefined && migrations.sources.length > 0)
      collectors['migrations'] = migrations;
    const config = this.#recorder.config();
    if (config !== undefined) {
      collectors['config'] =
        this.framework === undefined ? config : { ...config, framework: this.framework };
    }
    if (this.#user !== undefined || this.#guards.length > 0 || this.#strategies.length > 0) {
      const security: SecurityCollector = withDropped(
        {
          ...(this.#user ?? { roles: [] }),
          ...(this.#strategies.length === 0 ? {} : { strategies: this.#strategies }),
          ...(this.#guards.length === 0 ? {} : { guards: this.#guards }),
        },
        this.#dropped['security'],
      );
      collectors['security'] = security;
    }
    if (this.routes !== undefined && this.routes.length > 0) {
      const routing: RoutingCollector = {
        ...(this.route === undefined ? {} : { route: this.route }),
        ...(this.handler === undefined ? {} : { handler: this.handler }),
        ...(this.#params === undefined ? {} : { params: this.#params }),
        routes: this.routes,
      };
      collectors['routing'] = routing;
    }
    const customAlerts: Alert[] = [];
    const customSummaries: Record<string, CustomSummary> = {};
    for (const [name, entries] of this.#custom) {
      const spec = this.#recorder.custom.get(name);
      const summary =
        spec?.summarize === undefined
          ? undefined
          : this.#recorder.guarded(() => spec.summarize?.(entries));
      if (summary !== undefined) customSummaries[name] = summary;
      for (const alert of spec?.diagnose === undefined
        ? []
        : (this.#recorder.guarded(() => spec.diagnose?.(entries)) ?? [])) {
        customAlerts.push({
          code: `${name}/${alert.code}` as CustomAlertCode,
          severity: alert.severity ?? 'warning',
          message: alert.message,
          evidence: alert.evidence ?? {},
        });
      }
      const custom: CustomCollector = withDropped(
        {
          entries,
          ...(spec?.title === undefined ? {} : { title: spec.title }),
          ...(spec?.icon === undefined ? {} : { icon: spec.icon }),
          ...(spec?.panel === undefined ? {} : { panel: spec.panel }),
          ...(summary === undefined ? {} : { summary }),
        },
        this.#dropped[name],
      );
      collectors[name] = custom;
    }

    for (const name of this.#recorder.disabled) delete collectors[name];

    // Only the time spent while the profile was open counts: this build runs after the
    // response is sent and adds nothing to the request.
    const alerts: Alert[] = diagnose(
      {
        durationMs,
        db,
        ...(collectors['graphql'] === undefined
          ? {}
          : { graphql: collectors['graphql'] as GraphqlCollector }),
        ...(collectors['llm'] === undefined ? {} : { llm: collectors['llm'] as LlmCollector }),
        ...(collectors['httpClient'] === undefined
          ? {}
          : { httpClient: collectors['httpClient'] as HttpClientCollector }),
        ...(collectors['cache'] === undefined
          ? {}
          : { cache: collectors['cache'] as CacheCollector }),
        ...(collectors['serializer'] === undefined
          ? {}
          : { serializer: collectors['serializer'] as SerializerCollector }),
        ...(collectors['translation'] === undefined
          ? {}
          : { translation: collectors['translation'] as TranslationCollector }),
        ...(collectors['migrations'] === undefined
          ? {}
          : { migrations: collectors['migrations'] as MigrationsCollector }),
        logs,
        exception,
        performance: performanceData,
        dropped: this.#dropped,
        warmingUp: this.#recorder.countBuilt() <= this.#recorder.thresholds.profilerWarmUpProfiles,
      },
      this.#recorder.thresholds,
    );
    alerts.push(...customAlerts);

    const counts: ProfileCounts = {
      queries: this.#queries.length + (this.#dropped['db'] ?? 0),
      queryTimeMs: sum(this.#queries.map((query) => query.durationMs)),
      httpCalls: this.#calls.length + (this.#dropped['httpClient'] ?? 0),
      httpCallTimeMs: sum(this.#calls.map((call) => call.durationMs)),
      logErrors: this.#logs.filter((entry) => entry.level === 'error').length,
      logWarnings: this.#logs.filter(
        (entry) => entry.level === 'warn' || entry.level === 'deprecation',
      ).length,
      exceptions: this.#errors.length + (this.#dropped['exception'] ?? 0),
      dumps: this.#dumps.length + (this.#dropped['dump'] ?? 0),
      cacheCalls: this.#cacheCalls.length + (this.#dropped['cache'] ?? 0),
      messages: this.#messages.length + (this.#dropped['messages'] ?? 0),
      mails: this.#mails.length + (this.#dropped['mails'] ?? 0),
      ...(notifications.length === 0 ? {} : { notifications: notifications.length }),
      ...(this.#transitions.length === 0
        ? {}
        : { transitions: this.#transitions.length + (this.#dropped['workflow'] ?? 0) }),
      ...(this.#translations.size === 0
        ? {}
        : {
            translations: this.#translations.size,
            missingTranslations: [...this.#translations.values()].filter(
              (message) => message.status === 'missing',
            ).length,
          }),
      ...(this.#realtime.length === 0
        ? {}
        : { realtime: this.#realtime.length + (this.#dropped['realtime'] ?? 0) }),
      ...(this.#llmCalls.length === 0
        ? {}
        : {
            llmCalls: this.#llmCalls.length + (this.#dropped['llm'] ?? 0),
            llmTokens: sum(
              this.#llmCalls.map((call) => (call.inputTokens ?? 0) + (call.outputTokens ?? 0)),
            ),
          }),
    };
    const request = this.#request;
    const incomplete = alerts.some((alert) => alert.code === 'incomplete');
    const app = this.#recorder.appInfo(this.framework);

    return {
      token: this.token,
      schemaVersion: SCHEMA_VERSION,
      type: this.type,
      traceId: this.traceId,
      parentToken: this.parentToken,
      startedAt: new Date(this.#recorder.toEpoch(this.startTime)).toISOString(),
      durationMs: round3(durationMs),
      summary: {
        ...(request === undefined ? {} : { method: request.method, url: request.url }),
        ...(this.#response === undefined ? {} : { status: this.#response.status }),
        ...(this.route === undefined ? {} : { route: this.route }),
        ...(this.handler === undefined ? {} : { handler: this.handler }),
        ...(request?.ip === undefined ? {} : { ip: request.ip }),
        ...(this.name === undefined ? {} : { name: this.name }),
        ...(this.exitCode === undefined ? {} : { exitCode: this.exitCode }),
        ...(this.#user?.label === undefined || this.#recorder.disabled.has('security')
          ? {}
          : { user: this.#user.label }),
        ...(this.redirectedFrom === undefined ? {} : { redirectedFrom: this.redirectedFrom }),
        counts,
        alerts: alertCodes(alerts),
        ...(Object.keys(customSummaries).length === 0 ? {} : { custom: customSummaries }),
        ...(incomplete ? { incomplete: true } : {}),
      },
      app,
      collectors,
      spans,
      alerts,
    };
  }

  #body(body: BodyInput, enabled: boolean): CapturedBody {
    return captureBody(body, enabled, this.#recorder.limits.bodyBytes, this.#recorder.redactor);
  }

  #attributes(
    input: Readonly<Record<string, unknown>> | undefined,
  ): Record<string, AttributeValue> | undefined {
    if (input === undefined) return undefined;
    const redactor = this.#recorder.redactor;
    const maxLength = this.#recorder.limits.attributeLength;
    const output: Record<string, AttributeValue> = {};
    let count = 0;
    for (const [key, value] of Object.entries(input)) {
      if (key.startsWith('apiprofiler.')) continue;
      if (++count > 64) break;
      if (redactor.isSensitiveKey(key.split('.').pop() ?? key)) {
        output[key] = REDACTED;
      } else if (typeof value === 'string') {
        output[key] = value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        output[key] = value;
      } else if (Array.isArray(value)) {
        output[key] = value
          .slice(0, 50)
          .filter((item): item is string | number | boolean =>
            ['string', 'number', 'boolean'].includes(typeof item),
          );
      }
    }
    return count === 0 ? undefined : output;
  }

  #hasRoom(collector: string, length: number, limit: number): boolean {
    if (this.#recorder.disabled.has(collector)) return false;
    if (length < limit) return true;
    this.#dropped[collector] = (this.#dropped[collector] ?? 0) + 1;
    return false;
  }

  #record(callback: () => void): void {
    if (this.#state === 'closed') return;
    const started = performance.now();
    try {
      callback();
    } catch (error) {
      this.#recorder.reportError(error);
    } finally {
      if (this.#timing) this.#profilerTime += performance.now() - started;
    }
  }
}

/**
 * A session's own keys that are not the application's values: its id, a credential, above all.
 * Keys starting with `__` are a library's too (@fastify/session's metadata).
 */
const SESSION_INTERNALS = new Set(['cookie', 'id', 'sid', 'sessionId', 'encryptedSessionId']);

/** V8's heap in use: `process.memoryUsage()` would also read the resident size, from /proc on Linux. */
function heapUsed(): number {
  return getHeapStatistics().used_heap_size;
}

function rss(): number {
  return process.memoryUsage.rss();
}

function truncate(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

function sum(values: readonly number[]): number {
  return round3(values.reduce((total, value) => total + value, 0));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function withDropped<T extends object>(collector: T, dropped: number | undefined): T {
  return dropped === undefined || dropped === 0 ? collector : { ...collector, dropped };
}

/** A JSON value safe to store: plain JSON is kept, anything else is serialized. */
function toJsonValue(value: unknown, redactor: Redactor): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (isPlainJson(value, 0)) return redactor.redactValue(value);
  return serialize(value, { isSensitiveKey: redactor.isSensitiveKey });
}

function isPlainJson(value: unknown, depth: number): boolean {
  if (depth > 20) return false;
  if (value === null || ['string', 'boolean'].includes(typeof value)) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isPlainJson(item, depth + 1));
  if (typeof value !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value).every((item) => isPlainJson(item, depth + 1));
}

/** Keeps the header of a profile and drops its heavy data, saying why. */
function stripData(profile: MutableProfile, reason: string): void {
  const alert: Alert = {
    code: 'incomplete',
    severity: 'warning',
    message: `The data of this profile was left out: ${reason}.`,
    evidence: { reason },
  };
  profile.collectors = {};
  (profile as { spans: readonly SpanRecord[] }).spans = [];
  (profile as { alerts: readonly Alert[] }).alerts = [alert];
  (profile as { summary: Profile['summary'] }).summary = {
    ...profile.summary,
    alerts: alertCodes([...profile.alerts, alert]),
    incomplete: true,
  };
}
