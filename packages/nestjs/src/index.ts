import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ValidationInput } from '@apiprofiler/core';
import type { ProfilerOptions } from '@apiprofiler/node';
import {
  expressRoutes,
  getRuntime,
  handleNodeRequest,
  profileOfRequest,
  recordHandlerError,
  startAdapter,
  watchExpressViews,
} from '@apiprofiler/node';
import type {
  CallHandler,
  DynamicModule,
  ExecutionContext,
  MiddlewareConsumer,
  NestInterceptor,
  NestMiddleware,
  NestModule,
} from '@nestjs/common';
import { Injectable, Module, RequestMethod } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { Observable } from 'rxjs';
import { catchError, throwError } from 'rxjs';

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
    if (app !== undefined) watchExpressViews(context.switchToHttp().getResponse<object>());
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
