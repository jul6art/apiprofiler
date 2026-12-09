import type { IncomingMessage, ServerResponse } from 'node:http';
import { formatWithOptions } from 'node:util';
import type { ActiveProfile, GuardDecision, LogLevel, ValidationInput } from '@apiprofiler/core';
import type { ProfilerOptions, Runtime } from '@apiprofiler/node';
import {
  expressRoutes,
  getRuntime,
  handleNodeRequest,
  lifecycleStep,
  profileOfRequest,
  recordHandlerError,
  shapeOf,
  startAdapter,
  watchExpressJson,
  watchExpressViews,
} from '@apiprofiler/node';
import type {
  CallHandler,
  CanActivate,
  DynamicModule,
  ExecutionContext,
  MiddlewareConsumer,
  NestInterceptor,
  NestMiddleware,
  NestModule,
} from '@nestjs/common';
import {
  ClassSerializerInterceptor,
  ConsoleLogger,
  Injectable,
  Module,
  RequestMethod,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { GuardsConsumer } from '@nestjs/core/guards/guards-consumer.js';
import { InterceptorsConsumer } from '@nestjs/core/interceptors/interceptors-consumer.js';
import type { Observable } from 'rxjs';
import { catchError, finalize, isObservable, lastValueFrom, tap, throwError } from 'rxjs';

export type { ProfileOfOptions, ProfilerOptions, ResponseLike } from '@apiprofiler/node';
export { profileOf } from '@apiprofiler/node';

/** A request as Nest hands it over: Express's, or Fastify's with the Node request in `raw`. */
interface PlatformRequest {
  readonly raw?: IncomingMessage;
  readonly baseUrl?: string;
  readonly route?: { readonly path?: unknown };
  readonly routeOptions?: { readonly url?: string };
  readonly routerPath?: string;
  readonly params?: Record<string, string>;
  readonly app?: {
    readonly _router?: { readonly stack?: readonly object[] };
    readonly router?: { readonly stack?: readonly object[] };
  };
}

/** Adds the route, the controller method and the errors of each request to its profile. */
export class ProfilerInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const runtime = getRuntime();
    if (runtime === undefined || context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<PlatformRequest>();
    const profile = profileOfRequest(request.raw ?? request);
    const app = request.app;
    // NestJS on Express: `@Render()` goes through Express's res.render.
    if (app !== undefined) {
      watchExpressViews(context.switchToHttp().getResponse<object>());
      watchExpressJson(context.switchToHttp().getResponse<object>());
    }
    if (app !== undefined && runtime.routes === undefined) {
      // NestJS on Express: its routes are in the Express router.
      let table: ReturnType<typeof expressRoutes> | undefined;
      runtime.routes = () => {
        if (table === undefined) {
          try {
            table = expressRoutes(app._router?.stack ?? app.router?.stack);
          } catch {
            table = [];
          }
        }
        return table;
      };
    }
    if (profile !== undefined) {
      const expressPath = request.route?.path;
      const route =
        typeof expressPath === 'string'
          ? `${request.baseUrl ?? ''}${expressPath}`
          : (request.routeOptions?.url ?? request.routerPath);
      profile.setRoute(route, `${context.getClass().name}.${context.getHandler().name}`, {
        ...(request.params ?? {}),
      });
    }
    return next.handle().pipe(
      catchError((error: unknown) => {
        const failure = validationFailure(error);
        if (failure === undefined) recordHandlerError(runtime, profile, error);
        else profile?.addValidationFailure(failure);
        return throwError(() => error);
      }),
    );
  }
}
Injectable()(ProfilerInterceptor);

/**
 * The messages of an input a pipe refused: ValidationPipe throws a 400 whose `message` is the list
 * of class-validator's messages (`email must be an email`).
 */
function validationFailure(error: unknown): ValidationInput | undefined {
  try {
    const exception = error as { getStatus?: unknown; getResponse?: unknown } | null;
    if (typeof exception?.getStatus !== 'function' || typeof exception.getResponse !== 'function')
      return undefined;
    if (exception.getStatus() !== 400) return undefined;
    const message = (exception.getResponse() as { message?: unknown } | null)?.message;
    if (!Array.isArray(message) || message.length === 0) return undefined;
    return {
      source: 'nestjs',
      errors: message.map((item: unknown) => ({ message: String(item) })),
    };
  } catch {
    return undefined;
  }
}

const WATCHED = Symbol.for('apiprofiler.nestjs.guards');

/**
 * Wraps Nest's guard runner, which every guard of an HTTP route goes through (global, controller and
 * method guards), so that each guard's decision reaches the security panel. Each guard is handed
 * over in a wrapper that times it and reads its answer; Nest still decides, from the same answers.
 * The wrapper reads the running profiler when it is called: it outlives a profiler that stops.
 */
function watchGuards(): void {
  const prototype = GuardsConsumer.prototype as GuardsConsumer & { [WATCHED]?: true };
  if (prototype[WATCHED]) return;
  const tryActivate = prototype.tryActivate;
  Object.defineProperty(prototype, WATCHED, { value: true });
  prototype.tryActivate = function tryActivate$(
    this: GuardsConsumer,
    guards: CanActivate[],
    args: unknown[],
    ...rest: unknown[]
  ): Promise<boolean> {
    const runtime = getRuntime();
    const type = rest[2];
    let watched = guards;
    if (runtime !== undefined && (type === undefined || type === 'http') && guards?.length > 0) {
      const request = args[0] as { raw?: object } | undefined;
      const profile =
        typeof request === 'object' && request !== null
          ? profileOfRequest(request.raw ?? request)
          : undefined;
      if (profile !== undefined)
        watched = guards.map((guard) => ({
          canActivate: (context: ExecutionContext) => decide(runtime, profile, guard, context),
        }));
    }
    return (tryActivate as (...all: unknown[]) => Promise<boolean>).call(
      this,
      watched,
      args,
      ...rest,
    );
  };
}

/** Runs one guard, and records what it decided and how long it took. */
function decide(
  runtime: Runtime,
  profile: ActiveProfile,
  guard: CanActivate,
  context: ExecutionContext,
): boolean | Promise<boolean> {
  const name = providerName(guard);
  const started = runtime.recorder.now();
  const step = lifecycleStep(`guard - ${name}`);
  const record = (decision: GuardDecision['decision'], error?: unknown): void => {
    step(decision !== 'granted');
    profile.addGuardDecision({
      name,
      decision,
      startTime: started,
      durationMs: runtime.recorder.now() - started,
      ...(error === undefined
        ? {}
        : {
            error:
              error instanceof Error ? `${error.name}: ${error.message}` : String(error as unknown),
          }),
    });
  };
  let result: unknown;
  try {
    result = guard.canActivate(context);
  } catch (error) {
    record('error', error);
    throw error;
  }
  if (typeof result === 'boolean') {
    record(result ? 'granted' : 'denied');
    return result;
  }
  // As Nest does: an Observable's last value, or what a promise gives.
  const pending =
    typeof (result as { subscribe?: unknown } | null)?.subscribe === 'function'
      ? lastValueFrom(result as Observable<unknown>)
      : Promise.resolve(result);
  return pending.then(
    (value) => {
      // Nest reads the answer as a truth value.
      record(value ? 'granted' : 'denied');
      return Boolean(value);
    },
    (error: unknown) => {
      record('error', error);
      throw error;
    },
  );
}

const WATCHED_SERIALIZER = Symbol.for('apiprofiler.nestjs.serializer');

/** Times `ClassSerializerInterceptor`, which runs class-transformer on what a handler returns. */
function watchClassSerializer(): void {
  const prototype = ClassSerializerInterceptor.prototype as ClassSerializerInterceptor & {
    [WATCHED_SERIALIZER]?: true;
  };
  if (prototype[WATCHED_SERIALIZER] || typeof prototype.serialize !== 'function') return;
  const serialize = prototype.serialize;
  Object.defineProperty(prototype, WATCHED_SERIALIZER, { value: true });
  prototype.serialize = function serialize$(
    this: ClassSerializerInterceptor,
    ...args: Parameters<ClassSerializerInterceptor['serialize']>
  ): ReturnType<ClassSerializerInterceptor['serialize']> {
    const runtime = getRuntime();
    const profile = runtime?.currentProfile();
    if (runtime === undefined || profile === undefined) return serialize.apply(this, args);
    const start = runtime.recorder.now();
    const result = serialize.apply(this, args);
    const shape = shapeOf(args[0]);
    profile.addSerialization({
      serializer: 'class-transformer',
      ...(shape === undefined ? {} : { shape }),
      startTime: start,
      durationMs: runtime.recorder.now() - start,
    });
    return result;
  };
}

const WATCHED_INTERCEPTORS = Symbol.for('apiprofiler.nestjs.interceptors');

/**
 * Wraps Nest's interceptor runner, so that each interceptor of an HTTP route is a step of the
 * lifecycle, from its call until the stream it returns ends: an interceptor wraps the handler, and
 * the steps nest. The profiler's own interceptor is left out.
 */
function watchInterceptors(): void {
  const prototype = InterceptorsConsumer.prototype as InterceptorsConsumer & {
    [WATCHED_INTERCEPTORS]?: true;
  };
  if (prototype[WATCHED_INTERCEPTORS]) return;
  const intercept = prototype.intercept;
  Object.defineProperty(prototype, WATCHED_INTERCEPTORS, { value: true });
  prototype.intercept = function intercept$(
    this: InterceptorsConsumer,
    interceptors: NestInterceptor[],
    ...rest: unknown[]
  ): Promise<unknown> {
    const type = rest[4];
    const watched =
      getRuntime() !== undefined &&
      (type === undefined || type === 'http') &&
      interceptors?.length > 0
        ? interceptors.map((interceptor) =>
            interceptor instanceof ProfilerInterceptor ? interceptor : timed(interceptor),
          )
        : interceptors;
    return (intercept as (...all: unknown[]) => Promise<unknown>).call(this, watched, ...rest);
  };
}

/** An interceptor timed from its call until the stream it returns ends. */
function timed(interceptor: NestInterceptor): NestInterceptor {
  const name = providerName(interceptor);
  return {
    intercept(context: ExecutionContext, next: CallHandler) {
      const end = lifecycleStep(`interceptor - ${name}`);
      let failed = false;
      const watch = (stream: Observable<unknown>): Observable<unknown> =>
        stream.pipe(
          tap({
            error: () => {
              failed = true;
            },
          }),
          finalize(() => end(failed)),
        );
      let result: Observable<unknown> | Promise<Observable<unknown>>;
      try {
        result = interceptor.intercept(context, next);
      } catch (error) {
        end(true);
        throw error;
      }
      if (isObservable(result)) return watch(result);
      return Promise.resolve(result).then(
        (stream) => (isObservable(stream) ? watch(stream) : stream),
        (error: unknown) => {
          end(true);
          throw error;
        },
      );
    },
  };
}

/**
 * The class of a guard or an interceptor; `AuthGuard('jwt')` of @nestjs/passport is a mixin
 * named with a random id.
 */
function providerName(provider: CanActivate | NestInterceptor): string {
  const name = (provider as { constructor?: { name?: unknown } }).constructor?.name;
  if (typeof name !== 'string' || name === '' || name === 'Object') return 'anonymous';
  if (
    /^[\w-]{21}$/.test(name) &&
    typeof (provider as { getAuthenticateOptions?: unknown }).getAuthenticateOptions === 'function'
  )
    return 'AuthGuard';
  return name;
}

const WATCHED_LOGGER = Symbol.for('apiprofiler.nestjs.logger');
const MAX_MESSAGE = 10_000;

const NEST_LEVELS: Readonly<Record<string, LogLevel>> = {
  log: 'log',
  error: 'error',
  warn: 'warn',
  debug: 'debug',
  verbose: 'debug',
  fatal: 'error',
};

/**
 * Records what Nest's Logger prints: its ConsoleLogger writes to stdout and stderr itself, past
 * the console. Hooked where it prints, after its level check and with its context worked out, so a
 * level the application turned off is not recorded; a logger set with `useLogger()` (pino, winston)
 * is recorded by its own instrumentation.
 */
function watchLogger(): void {
  const prototype = ConsoleLogger.prototype as unknown as Record<PropertyKey, unknown>;
  const printMessages = prototype['printMessages'];
  const printStackTrace = prototype['printStackTrace'];
  if (prototype[WATCHED_LOGGER] === true || typeof printMessages !== 'function') return;
  Object.defineProperty(prototype, WATCHED_LOGGER, { value: true });
  // An error's line waits for its stack: Nest 11 hands it to printMessages, Nest 10 prints it
  // right after, with printStackTrace.
  let waiting: { readonly record: (stack: unknown) => void } | undefined;
  const flush = (stack?: unknown): void => {
    const pending = waiting;
    waiting = undefined;
    pending?.record(stack);
  };
  prototype['printMessages'] = function printMessages$(
    this: ConsoleLogger,
    messages: unknown,
    context?: unknown,
    level?: unknown,
    ...rest: unknown[]
  ): unknown {
    flush();
    const stack = rest[1];
    if ((level === 'error' || level === 'fatal') && stack === undefined) {
      const pending = { record: (later: unknown) => recordLog(messages, context, level, later) };
      waiting = pending;
      queueMicrotask(() => {
        if (waiting === pending) flush();
      });
    } else {
      recordLog(messages, context, level, stack);
    }
    return (printMessages as (...all: unknown[]) => unknown).call(
      this,
      messages,
      context,
      level,
      ...rest,
    );
  };
  if (typeof printStackTrace === 'function')
    prototype['printStackTrace'] = function printStackTrace$(
      this: ConsoleLogger,
      stack: unknown,
      ...rest: unknown[]
    ): unknown {
      flush(stack);
      return (printStackTrace as (...all: unknown[]) => unknown).call(this, stack, ...rest);
    };
}

/** One entry per call: `[Context] message`, as Nest prints it, with the stack of an error. */
function recordLog(messages: unknown, context: unknown, level: unknown, stack: unknown): void {
  const runtime = getRuntime();
  const profile = runtime?.currentProfile();
  if (runtime === undefined || profile === undefined) return;
  try {
    const text = (Array.isArray(messages) ? messages : [messages])
      .map((message) =>
        typeof message === 'string' ? message : formatWithOptions({ depth: 4 }, '%O', message),
      )
      .join('\n');
    const message = [
      typeof context === 'string' && context !== '' ? `[${context}] ${text}` : text,
      ...(typeof stack === 'string' && stack !== '' ? [stack] : []),
    ].join('\n');
    const spanId = runtime.spans?.activeSpanId();
    profile.addLog({
      level: NEST_LEVELS[String(level)] ?? 'log',
      message: message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message,
      source: 'nestjs',
      ...(spanId === undefined ? {} : { spanId }),
    });
  } catch (error) {
    runtime.reportError(error);
  }
}

/** Serves the profiler under its path; every other request goes on. */
export class ProfilerMiddleware implements NestMiddleware {
  use(
    request: IncomingMessage & { raw?: IncomingMessage },
    response: ServerResponse & { raw?: ServerResponse },
    next: () => void,
  ): void {
    const runtime = getRuntime();
    if (runtime === undefined) {
      next();
      return;
    }
    handleNodeRequest(runtime, request.raw ?? request, response.raw ?? response).then(
      (handled) => {
        if (!handled) next();
      },
      (error: unknown) => {
        runtime.reportError(error);
        next();
      },
    );
  }
}
Injectable()(ProfilerMiddleware);

/** The module: `imports: [ProfilerModule.forRoot()]` in the root module. */
export class ProfilerModule implements NestModule {
  static forRoot(options: ProfilerOptions = {}): DynamicModule {
    const runtime = startAdapter('nestjs', options);
    if (runtime !== undefined) {
      watchGuards();
      watchInterceptors();
      watchClassSerializer();
      watchLogger();
    }
    return {
      module: ProfilerModule,
      global: true,
      providers:
        runtime === undefined ? [] : [{ provide: APP_INTERCEPTOR, useClass: ProfilerInterceptor }],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    if (getRuntime() === undefined) return;
    consumer.apply(ProfilerMiddleware).forRoutes({ path: '*', method: RequestMethod.ALL });
  }
}
Module({})(ProfilerModule);
