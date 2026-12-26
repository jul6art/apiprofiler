import type { CodeLocation } from './profile.ts';
import type { SerializedValue } from './serialize.ts';

/**
 * Data shapes of the built-in collectors, stored under `profile.collectors[<key>]`.
 *
 * Times (`start`) are milliseconds from the start of the profile, like span times.
 */

export type Headers = Readonly<Record<string, string | readonly string[]>>;

/** A captured request or response body. */
export interface CapturedBody {
  readonly contentType?: string;
  /** Size in bytes of what went through, including what was not kept. */
  readonly size: number;
  readonly truncated: boolean;
  /** Parsed and redacted value of a JSON or form body. */
  readonly value?: unknown;
  /** Text of any other text body, possibly truncated. */
  readonly text?: string;
  /** Why the body was not kept. */
  readonly omitted?: 'binary' | 'disabled' | 'unparsable';
}

export interface RequestCollector {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  readonly query: Readonly<Record<string, unknown>>;
  readonly headers: Headers;
  /** Cookie names; their values are always redacted. */
  readonly cookies: readonly string[];
  readonly httpVersion?: string;
  readonly ip?: string;
  /** The port the application received the request on, from its socket: a replay goes there. */
  readonly port?: number;
  readonly body?: CapturedBody;
  readonly route?: string;
  readonly handler?: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly response?: {
    readonly status: number;
    readonly statusMessage?: string;
    readonly headers: Headers;
    readonly body?: CapturedBody;
    /** The client went away before the response was complete. */
    readonly aborted?: boolean;
  };
  /** The session, as the request left it (express-session, @fastify/session). */
  readonly session?: SessionRecord;
}

/** The values of a session, masked as bodies are; its id, a credential, is never kept. */
export interface SessionRecord {
  readonly keys: readonly string[];
  readonly data: SerializedValue;
}

export interface QueryRecord {
  /** Index of the query in the profile, from 1. */
  readonly id: number;
  /** Database system, as OpenTelemetry names it: `postgresql`, `mysql`, `mongodb`… */
  readonly system: string;
  readonly statement: string;
  /** Statement with its literals replaced by `?`: equal for the queries of an N+1. */
  readonly normalized: string;
  readonly params?: readonly unknown[];
  readonly operation?: string;
  readonly database?: string;
  readonly start: number;
  readonly durationMs: number;
  readonly spanId?: string;
  readonly error?: string;
  readonly rows?: number;
  readonly origin?: CodeLocation;
}

export interface DbCollector {
  readonly queries: readonly QueryRecord[];
  readonly dropped?: number;
}

export type LogLevel = 'debug' | 'info' | 'log' | 'warn' | 'error' | 'deprecation';

export interface LogEntry {
  readonly level: LogLevel;
  readonly message: string;
  /** `console`, `process` (warnings and deprecations), or a logger's name. */
  readonly source: string;
  readonly start: number;
  readonly spanId?: string;
  /** Structured arguments beyond the message, serialized and redacted. */
  readonly context?: readonly SerializedValue[];
  readonly code?: string;
}

export interface LogsCollector {
  readonly entries: readonly LogEntry[];
  readonly dropped?: number;
}

export interface HttpCallRecord {
  readonly method: string;
  readonly url: string;
  readonly status?: number;
  readonly start: number;
  readonly durationMs: number;
  readonly spanId?: string;
  readonly error?: string;
  /** Token of the profile of the called service, read from its `X-Debug-Token` header. */
  readonly profileToken?: string;
  readonly profileLink?: string;
}

/** The migrations of one tool: those the database has, and those it is still missing. */
export interface MigrationSource {
  readonly tool: 'prisma' | 'knex' | 'drizzle' | 'typeorm';
  /** The folder of the migrations, from the root of the project. */
  readonly directory: string;
  readonly applied: number;
  /** The migrations of the folder the database has not run, oldest first. */
  readonly pending: readonly string[];
  readonly lastApplied?: string;
  /** Why the database could not be read. */
  readonly error?: string;
  /** When the database was read, ISO 8601: the panel of the whole process, read now and then. */
  readonly checkedAt: string;
}

export interface MigrationsCollector {
  readonly sources: readonly MigrationSource[];
}

/** A transition of a state machine (XState): the event, and the states before and after. */
export interface WorkflowTransition {
  /** The machine's id: `order`. */
  readonly machine: string;
  readonly event: string;
  /** The state before, as a path (`payment.pending`); absent when the machine starts. */
  readonly from?: string;
  readonly to: string;
  readonly start: number;
}

export interface WorkflowCollector {
  readonly transitions: readonly WorkflowTransition[];
  readonly dropped?: number;
}

/** A translation key a request used, once per key, locale and outcome, with its count. */
export interface TranslationRecord {
  readonly key: string;
  readonly namespace?: string;
  /** The locale asked for. */
  readonly locale?: string;
  /** The locale the text came from, when it fell back to another. */
  readonly usedLocale?: string;
  readonly status: 'found' | 'fallback' | 'missing';
  readonly count: number;
  /** When the key was first used. */
  readonly start: number;
}

export interface TranslationCollector {
  /** The locale most asked for. */
  readonly locale?: string;
  /** Missing first, then fallbacks, then found, each by key. */
  readonly messages: readonly TranslationRecord[];
  readonly dropped?: number;
}

/** The serialization of a response: what turned the handler's value into the body. */
export interface SerializationRecord {
  /** `JSON.stringify`, `fast-json-stringify` (a Fastify response schema), `class-transformer`… */
  readonly serializer: string;
  /** The schema it followed, when there is one: Fastify's response schema for this status. */
  readonly schema?: string;
  /** The value serialized: `array of 120`, `object of 8 keys`. */
  readonly shape?: string;
  readonly bytes?: number;
  readonly start: number;
  readonly durationMs: number;
}

export interface SerializerCollector {
  readonly serializations: readonly SerializationRecord[];
}

/** A message of a realtime connection (Socket.IO): received from a client, or sent to clients. */
export interface RealtimeRecord {
  readonly direction: 'in' | 'out';
  readonly system: string;
  readonly event: string;
  readonly namespace?: string;
  /** The rooms a message is sent to. */
  readonly rooms?: readonly string[];
  readonly start: number;
  readonly durationMs: number;
  readonly error?: string;
}

export interface RealtimeCollector {
  readonly events: readonly RealtimeRecord[];
  readonly dropped?: number;
}

/** A notification sent through a provider's API: an outgoing call the notifier panel recognizes. */
export interface NotificationRecord {
  /** `twilio`, `slack`, `firebase`, `resend`… */
  readonly provider: string;
  readonly channel: 'sms' | 'chat' | 'push' | 'email' | 'voice';
  readonly method: string;
  readonly url: string;
  readonly status?: number;
  readonly start: number;
  readonly durationMs: number;
  readonly error?: string;
  /** The span of the outgoing call, in the timeline and the HTTP client panel. */
  readonly spanId?: string;
}

export interface NotifierCollector {
  readonly notifications: readonly NotificationRecord[];
}

export interface HttpClientCollector {
  readonly calls: readonly HttpCallRecord[];
  readonly dropped?: number;
}

export interface StackFrame extends CodeLocation {
  /** The frame belongs to the application, not to `node_modules` or Node itself. */
  readonly app: boolean;
}

export interface CodeSnippet {
  readonly file: string;
  /** Line number of `lines[0]`. */
  readonly firstLine: number;
  readonly line: number;
  readonly lines: readonly string[];
}

export type ExceptionSource = 'handler' | 'uncaught' | 'unhandled-rejection' | 'span';

/** An error and its chain of causes. */
export interface ExceptionDetails {
  readonly name: string;
  readonly message: string;
  readonly stack: string;
  readonly frames: readonly StackFrame[];
  readonly code?: string;
  readonly snippet?: CodeSnippet;
  readonly cause?: ExceptionDetails;
}

export interface ExceptionRecord extends ExceptionDetails {
  readonly source: ExceptionSource;
  readonly start: number;
}

export interface ExceptionCollector {
  readonly errors: readonly ExceptionRecord[];
  readonly dropped?: number;
}

export interface DumpRecord {
  readonly value: SerializedValue;
  readonly start: number;
  readonly origin?: CodeLocation;
  readonly label?: string;
}

export interface DumpCollector {
  readonly dumps: readonly DumpRecord[];
  readonly dropped?: number;
}

export interface EventLoopBlock {
  readonly start: number;
  readonly durationMs: number;
  /** Spans open while the loop was blocked: one of them blocked it. */
  readonly openSpans: readonly string[];
}

export interface PerformanceCollector {
  readonly memory: {
    readonly heapUsedStart: number;
    readonly heapUsedEnd: number;
    readonly rss: number;
  };
  readonly eventLoop: {
    readonly maxDelayMs: number;
    readonly blocks: readonly EventLoopBlock[];
  };
  /** Time spent in the profiler's own code for this profile. */
  readonly profilerTimeMs: number;
  /** Time per span category, children excluded. */
  readonly categories: Readonly<Record<string, number>>;
}

export interface ConfigCollector {
  readonly runtime: {
    readonly node: string;
    readonly v8: string;
    readonly platform: string;
    readonly arch: string;
  };
  readonly framework?: { readonly name: string; readonly version: string };
  /** Names of the environment variables; values are never stored. */
  readonly env: readonly string[];
  /** Installed versions of the dependencies of the project's `package.json`. */
  readonly dependencies: Readonly<Record<string, string>>;
  readonly execArgv: readonly string[];
  readonly argv: readonly string[];
  readonly cwd: string;
  /** Collection that is on: `opentelemetry` (preload), `adapter`, `generic`. */
  readonly mode: readonly string[];
}

/** A call to a cache store (Redis, Memcached). */
export interface CacheCallRecord {
  readonly system: string;
  readonly operation: string;
  /** The command with its key, as the instrumentation reports it (values are not kept). */
  readonly statement?: string;
  readonly start: number;
  readonly durationMs: number;
  readonly spanId?: string;
  readonly error?: string;
  /** For a read: whether the key was found. */
  readonly hit?: boolean;
  /** Where the application made the call. */
  readonly origin?: CodeLocation;
}

export interface CacheCollector {
  readonly calls: readonly CacheCallRecord[];
  readonly dropped?: number;
}

/** A message sent to a queue or a topic during the profile. */
export interface MessageRecord {
  /** amqp, kafka, bullmq… as OpenTelemetry names it. */
  readonly system: string;
  readonly operation: string;
  readonly destination?: string;
  readonly start: number;
  readonly durationMs: number;
  readonly spanId?: string;
  readonly error?: string;
}

export interface MessagesCollector {
  readonly messages: readonly MessageRecord[];
  readonly dropped?: number;
}

/** An e-mail sent during the profile. */
export interface MailRecord {
  readonly from?: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject?: string;
  readonly text?: string;
  /** The HTML of the message, shown in a sandboxed frame without scripts. */
  readonly html?: string;
  readonly attachments: readonly { readonly filename: string; readonly contentType?: string }[];
  readonly start: number;
  readonly durationMs: number;
  readonly messageId?: string;
  readonly error?: string;
}

export interface MailsCollector {
  readonly mails: readonly MailRecord[];
  readonly dropped?: number;
}

/** An input the framework refused: the schema's errors, by path. */
export interface ValidationFailure {
  /** fastify, nestjs… */
  readonly source: string;
  /** body, querystring, params, headers, when the framework says. */
  readonly location?: string;
  readonly errors: readonly {
    readonly path?: string;
    readonly message: string;
    readonly keyword?: string;
  }[];
  readonly start: number;
}

export interface ValidationCollector {
  readonly failures: readonly ValidationFailure[];
}

/** A template rendered during the profile. */
export interface RenderRecord {
  readonly template: string;
  readonly start: number;
  readonly durationMs?: number;
  /** Names of the data given to the template; the values are not kept. */
  readonly keys: readonly string[];
  readonly error?: string;
}

export interface ViewsCollector {
  readonly renders: readonly RenderRecord[];
  readonly dropped?: number;
}

/** An event an application's emitter emitted during the profile, with `watchEvents()`. */
export interface EventRecord {
  /** The name given to the emitter, or its class. */
  readonly emitter: string;
  readonly event: string;
  /** Listeners called; an event nobody listens to has none. */
  readonly listeners: number;
  readonly start: number;
  /** Time spent in the listeners, until the last synchronous one returned. */
  readonly durationMs: number;
  /** Where the application emitted it. */
  readonly origin?: CodeLocation;
}

export interface EventsCollector {
  readonly events: readonly EventRecord[];
  readonly dropped?: number;
}

/** A GraphQL operation executed during the profile. */
export interface GraphqlOperation {
  /** query, mutation or subscription. */
  readonly type: string;
  readonly name?: string;
  /** The document, its literal values masked. */
  readonly document?: string;
  readonly start: number;
  readonly durationMs: number;
  /** Messages of the errors of its result. */
  readonly errors: readonly string[];
}

/** A resolver run during the profile; default resolvers, which read a property, are left out. */
export interface GraphqlResolver {
  /** The parent type and the field: `Order.customer`. */
  readonly field: string;
  /** The path in the response: `orders.3.customer`. */
  readonly path: string;
  readonly returnType?: string;
  readonly start: number;
  readonly durationMs: number;
  readonly error?: string;
}

export interface GraphqlCollector {
  readonly operations: readonly GraphqlOperation[];
  readonly resolvers: readonly GraphqlResolver[];
  readonly dropped?: number;
}

/** What a guard decided about a request. */
export interface GuardDecision {
  /** The guard's class: `RolesGuard`. */
  readonly name: string;
  /** `error` when the guard threw (an `UnauthorizedException`, say) instead of answering. */
  readonly decision: 'granted' | 'denied' | 'error';
  readonly start: number;
  readonly durationMs: number;
  /** The exception the guard threw. */
  readonly error?: string;
}

/** The user a request was made as, how it was authenticated, and what its guards decided. */
export interface SecurityCollector {
  /** A short name: the user's username, email, name or id. Absent for an anonymous request. */
  readonly label?: string;
  readonly roles: readonly string[];
  /** The user object, serialized and redacted. Absent for an anonymous request. */
  readonly user?: SerializedValue;
  /** The authentication strategies tried, in order: passport's `jwt`, `local`. */
  readonly strategies?: readonly string[];
  /** The guards that ran, in order: a guard that denied or threw is the last. */
  readonly guards?: readonly GuardDecision[];
  readonly dropped?: number;
}

/** A route of the application's table. */
export interface RouteEntry {
  readonly method: string;
  readonly path: string;
  readonly handler: string;
}

/** The route a request matched, and the application's whole table. */
export interface RoutingCollector {
  readonly route?: string;
  readonly handler?: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly routes: readonly RouteEntry[];
}

/** A call to a language model's API, seen at the `fetch` level whatever the SDK. */
export interface LlmCall {
  /** The wire format: `openai` (chat completions, responses, embeddings), `anthropic`, `gemini`, `ollama`. */
  readonly api: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  /** Who answers: `openai`, `anthropic`, `mistral`, `groq`…, or the host of another server. */
  readonly provider: string;
  /** `chat`, `responses`, `messages`, `embeddings`, `completions`, `generate`… */
  readonly operation: string;
  /** The model asked for. */
  readonly model?: string;
  /** The model that answered, when it says. */
  readonly responseModel?: string;
  /** The URL, its secrets masked (Gemini's `key`). */
  readonly url: string;
  readonly stream: boolean;
  readonly status?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  /** Input tokens read from the provider's prompt cache. */
  readonly cacheReadTokens?: number;
  /** Input tokens written to the provider's prompt cache. */
  readonly cacheWriteTokens?: number;
  /** Output tokens spent reasoning, when the provider counts them apart. */
  readonly reasoningTokens?: number;
  /** Why the generation stopped: `stop`, `end_turn`, `length`, `tool_calls`… */
  readonly finishReason?: string;
  /** The messages of the request (or its inputs). */
  readonly messages?: number;
  /** The tools the model called. */
  readonly toolCalls?: readonly string[];
  readonly start: number;
  readonly durationMs: number;
  /** Until the first chunk of a streamed answer. */
  readonly firstChunkMs?: number;
  /** The request's body, parsed and masked; left out when bodies are not captured. */
  readonly request?: SerializedValue;
  /** The text of the answer, cut at the body limit; left out when bodies are not captured. */
  readonly answer?: string;
  readonly truncated?: boolean;
  /** A hash of the request's body: the same request sent twice has the same. */
  readonly fingerprint: string;
  readonly error?: string;
}

export interface LlmCollector {
  readonly calls: readonly LlmCall[];
  readonly dropped?: number;
}

/**
 * Where the time of a node of a CPU profile went: the application's code, a library, Node
 * itself, the garbage collector, V8's own work, or nothing to run.
 */
export type CpuCategory = 'app' | 'library' | 'node' | 'gc' | 'program' | 'idle';

/** A function in the call tree of a CPU profile, at one place in the tree. */
export interface CpuNode {
  /** The index of the caller in `nodes`; -1 for the root. */
  readonly parent: number;
  readonly name: string;
  /** The file of the function, relative to the project for its own code. */
  readonly file?: string;
  readonly line?: number;
  readonly category: CpuCategory;
  /** Time spent in the function itself. */
  readonly selfMs: number;
  /** Time spent in the function and in what it called. */
  readonly totalMs: number;
}

/** A function and the time spent in it, all its calls added up. */
export interface CpuHotFunction {
  readonly name: string;
  readonly file?: string;
  readonly line?: number;
  readonly category: CpuCategory;
  readonly selfMs: number;
}

/**
 * A CPU profile of the request, sampled by V8 while it ran (asked with the
 * `X-Apiprofiler-Cpu: 1` header, or a replay with the CPU profiled).
 */
export interface CpuCollector {
  /** The interval V8 was asked to sample at, in microseconds. */
  readonly intervalUs: number;
  readonly durationMs: number;
  readonly samples: number;
  /** The call tree, depth first: the root first, each node after its caller. */
  readonly nodes: readonly CpuNode[];
  /** The functions that took the most time of their own, the most first. */
  readonly hot: readonly CpuHotFunction[];
  /** The time of each category, from every sample. */
  readonly categories: Readonly<Partial<Record<CpuCategory, number>>>;
  /** The smallest nodes were left out; their time is in their callers' totals. */
  readonly truncated?: boolean;
  /** Other requests ran while V8 sampled: their work is in the profile too. */
  readonly concurrent?: number;
  /** Why there is no profile: another request was being profiled, or the runtime has no profiler. */
  readonly unavailable?: string;
}

/** A column of a table of a custom panel: a field of the entries, and how to show it. */
export interface PanelColumn {
  readonly key: string;
  readonly label?: string;
  readonly format?: 'text' | 'number' | 'duration' | 'bytes' | 'code' | 'json';
}

/**
 * A section of a custom panel, described by data: the UI draws it, nothing is compiled. A table
 * has a row per entry; key-value shows the fields of the last entry; code, a block per entry of
 * one field; json, the entries as a tree; timeline, a bar per entry from its start and duration.
 */
export type PanelSection =
  | { readonly type: 'table'; readonly title?: string; readonly columns: readonly PanelColumn[] }
  | { readonly type: 'keyValue'; readonly title?: string; readonly keys?: readonly string[] }
  | {
      readonly type: 'code';
      readonly title?: string;
      readonly key: string;
      readonly language?: string;
    }
  | { readonly type: 'json'; readonly title?: string }
  | {
      readonly type: 'timeline';
      readonly title?: string;
      /** The field that names a bar. */
      readonly label: string;
      /** The fields of its start and duration, in milliseconds: `start` and `durationMs`. */
      readonly start?: string;
      readonly duration?: string;
    };

/** What a custom collector says of its entries, for the toolbar, the list and the MCP server. */
export interface CustomSummary {
  readonly count?: number;
  readonly label?: string;
}

/** A panel of the application's own: `record()`, or a collector of `defineCollector()`. */
export interface CustomCollector {
  readonly entries: readonly unknown[];
  readonly dropped?: number;
  readonly title?: string;
  /** One of the UI's icons; another name shows the custom one. */
  readonly icon?: string;
  readonly panel?: readonly PanelSection[];
  readonly summary?: CustomSummary;
}

/** The keys of the built-in collectors. */
export interface BuiltInCollectors {
  readonly request?: RequestCollector;
  readonly performance?: PerformanceCollector;
  readonly exception?: ExceptionCollector;
  readonly logs?: LogsCollector;
  readonly httpClient?: HttpClientCollector;
  readonly db?: DbCollector;
  readonly dump?: DumpCollector;
  readonly config?: ConfigCollector;
  readonly routing?: RoutingCollector;
  readonly security?: SecurityCollector;
  readonly cache?: CacheCollector;
  readonly messages?: MessagesCollector;
  readonly mails?: MailsCollector;
  readonly validation?: ValidationCollector;
  readonly views?: ViewsCollector;
  readonly graphql?: GraphqlCollector;
  readonly events?: EventsCollector;
  readonly llm?: LlmCollector;
  readonly cpu?: CpuCollector;
  readonly notifier?: NotifierCollector;
  readonly realtime?: RealtimeCollector;
  readonly serializer?: SerializerCollector;
  readonly translation?: TranslationCollector;
  readonly workflow?: WorkflowCollector;
  readonly migrations?: MigrationsCollector;
}

/** Names of the built-in panels, in display order. */
export const BUILT_IN_PANELS: readonly (keyof BuiltInCollectors)[] = [
  'request',
  'performance',
  'cpu',
  'exception',
  'logs',
  'db',
  'httpClient',
  'dump',
  'config',
  'migrations',
  'routing',
  'security',
  'cache',
  'messages',
  'realtime',
  'mails',
  'notifier',
  'validation',
  'serializer',
  'translation',
  'workflow',
  'views',
  'graphql',
  'llm',
  'events',
];
