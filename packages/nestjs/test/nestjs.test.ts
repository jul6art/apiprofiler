import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { LogsCollector, SecurityCollector, SerializerCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { getRuntime } from '@apiprofiler/node';
import { adapterSuite } from '@apiprofiler/test-suite';
import type {
  CallHandler,
  CanActivate,
  ExecutionContext,
  NestInterceptor,
  PipeTransform,
} from '@nestjs/common';
import {
  BadRequestException,
  Body,
  ClassSerializerInterceptor,
  ConsoleLogger,
  Controller,
  Get,
  Injectable,
  Logger,
  Module,
  Param,
  Post,
  Render,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Exclude } from 'class-transformer';
import type { Observable } from 'rxjs';
import { of } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ProfilerModule, profileOf } from '../src/index.ts';

// Decorators applied as functions: the tests run without TypeScript's decorator syntax.
class UsersController {
  getUser(id: string): { id: string } {
    console.log(`loading user ${id}`);
    return { id };
  }

  createUser(body: unknown): unknown {
    return body;
  }

  fail(): never {
    throw new Error('boom');
  }

  signup(body: unknown): unknown {
    return body;
  }

  page(): { title: string } {
    return { title: 'Hello' };
  }
}

/** Refuses a body as ValidationPipe does, without class-validator. */
class SignupPipe implements PipeTransform {
  transform(value: { email?: unknown } | undefined): unknown {
    if (typeof value?.email !== 'string' || !value.email.includes('@'))
      throw new BadRequestException(['email must be an email']);
    return value;
  }
}
Controller()(UsersController);
const method = (name: keyof UsersController) =>
  [
    UsersController.prototype,
    name,
    Object.getOwnPropertyDescriptor(UsersController.prototype, name) as PropertyDescriptor,
  ] as const;
Get('users/:id')(...method('getUser'));
Param('id')(UsersController.prototype, 'getUser', 0);
Post('users')(...method('createUser'));
Body()(UsersController.prototype, 'createUser', 0);
Get('error')(...method('fail'));
Post('signup')(...method('signup'));
Body(new SignupPipe())(UsersController.prototype, 'signup', 0);
Get('page')(...method('page'));
Render('page')(...method('page'));

/** A template engine of one line: `{{name}}` reads the data. */
function renderHtml(
  file: string,
  data: object,
  callback: (error: unknown, html?: string) => void,
): void {
  readFile(file, 'utf8').then(
    (template) =>
      callback(
        null,
        template.replaceAll(/\{\{(\w+)\}\}/g, (_, key: string) =>
          String((data as Record<string, unknown>)[key]),
        ),
      ),
    callback,
  );
}

adapterSuite({
  framework: 'nestjs',
  routesFile: fileURLToPath(import.meta.url),
  handlerNames: false,
  validation: true,
  views: true,
  async start({ storage, port }: { storage: MemoryStorage; port: number }) {
    class AppModule {}
    Module({
      imports: [ProfilerModule.forRoot({ storage, port })],
      controllers: [UsersController],
    })(AppModule);
    const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false });
    app.engine('html', renderHtml);
    app.setBaseViewsDir(fileURLToPath(new URL('views', import.meta.url)));
    app.setViewEngine('html');
    await app.listen(0, '127.0.0.1');
    const { port: listening } = app.getHttpServer().address() as AddressInfo;
    return {
      url: `http://localhost:${listening}`,
      close: async () => {
        await app.close();
        await getRuntime()?.stop();
      },
    };
  },
});

/** Signs in whoever sends `x-user`, with the roles of `x-roles`; refuses everyone else. */
class TokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<IncomingMessage & { user?: object }>();
    const username = request.headers['x-user'];
    if (typeof username !== 'string') throw new UnauthorizedException();
    request.user = { username, roles: String(request.headers['x-roles'] ?? '').split(',') };
    return true;
  }
}
Injectable()(TokenGuard);

/** Lets admins in, with an Observable as Nest allows. */
class RolesGuard implements CanActivate {
  canActivate(context: ExecutionContext): Observable<boolean> {
    const { user } = context.switchToHttp().getRequest<{ user: { roles: string[] } }>();
    return of(user.roles.includes('admin'));
  }
}
Injectable()(RolesGuard);

/** Wraps the stream the handler gives, as interceptors do. */
class TimingInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle();
  }
}
Injectable()(TimingInterceptor);

/** A user whose password class-transformer leaves out. */
class UserEntity {
  id = 0;
  name = '';
  password = '';
  constructor(fields: Partial<UserEntity>) {
    Object.assign(this, fields);
  }
}
Exclude()(UserEntity.prototype, 'password');

class AdminController {
  admin(): string {
    return 'welcome';
  }

  account(): UserEntity {
    return new UserEntity({ id: 1, name: 'ada', password: 'hunter2' });
  }

  me(): string {
    return 'me';
  }
}
Controller()(AdminController);
const adminMethod = (name: keyof AdminController) =>
  [
    AdminController.prototype,
    name,
    Object.getOwnPropertyDescriptor(AdminController.prototype, name) as PropertyDescriptor,
  ] as const;
Get('admin')(...adminMethod('admin'));
UseGuards(TokenGuard, RolesGuard)(...adminMethod('admin'));
UseInterceptors(TimingInterceptor)(...adminMethod('admin'));
Get('me')(...adminMethod('me'));
Get('account')(...adminMethod('account'));
UseInterceptors(ClassSerializerInterceptor)(...adminMethod('account'));
UseGuards(AuthGuard('header'))(...adminMethod('me'));

// The passport that @nestjs/passport uses, with a strategy that signs in whoever sends `x-user`.
const passport = createRequire(import.meta.url)('passport') as {
  use(name: string, strategy: object): void;
  Strategy: new () => { success(user: object): void; fail(status: number): void };
};
class HeaderStrategy extends passport.Strategy {
  name = 'header';
  authenticate(request: IncomingMessage): void {
    const user = request.headers['x-user'];
    if (typeof user === 'string') this.success({ username: user, roles: [] });
    else this.fail(401);
  }
}
passport.use('header', new HeaderStrategy());

describe('nestjs guards', () => {
  const storage = new MemoryStorage();
  let url: string;
  let close: () => Promise<void>;

  beforeAll(async () => {
    class GuardedModule {}
    Module({
      imports: [ProfilerModule.forRoot({ storage, port: 0 })],
      controllers: [AdminController],
    })(GuardedModule);
    const app = await NestFactory.create<NestExpressApplication>(GuardedModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    url = `http://localhost:${(app.getHttpServer().address() as AddressInfo).port}`;
    close = async () => {
      await app.close();
      await getRuntime()?.stop();
    };
  });
  afterAll(async () => {
    await close();
  });

  const security = async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${url}${path}`, { headers });
    const profile = await profileOf(response, { storage });
    const lifecycle = profile.spans
      .filter((span) => span.category === 'middleware')
      .map((span) => [span.name, span.status]);
    return {
      status: response.status,
      security: profile.collectors['security'] as SecurityCollector,
      lifecycle,
    };
  };

  it('records the decision of each guard, in order, up to the one that refuses', async () => {
    const anonymous = await security('/admin');
    expect(anonymous.status).toBe(401);
    expect(anonymous.security).toEqual({
      roles: [],
      guards: [
        {
          name: 'TokenGuard',
          decision: 'error',
          start: expect.any(Number),
          durationMs: expect.any(Number),
          error: 'UnauthorizedException: Unauthorized',
        },
      ],
    });

    const user = await security('/admin', { 'x-user': 'bob', 'x-roles': 'editor' });
    expect(user.status).toBe(403);
    expect(user.security).toMatchObject({
      label: 'bob',
      roles: ['editor'],
      guards: [
        { name: 'TokenGuard', decision: 'granted' },
        { name: 'RolesGuard', decision: 'denied' },
      ],
    });

    const admin = await security('/admin', { 'x-user': 'ada', 'x-roles': 'admin' });
    expect(admin.status).toBe(200);
    expect(admin.security.guards?.map((guard) => guard.decision)).toEqual(['granted', 'granted']);
  });

  it('puts the guards and the interceptors in the lifecycle of the request', async () => {
    const admin = await security('/admin', { 'x-user': 'ada', 'x-roles': 'admin' });
    expect(admin.lifecycle).toEqual([
      ['guard - TokenGuard', 'unset'],
      ['guard - RolesGuard', 'unset'],
      ['interceptor - TimingInterceptor', 'unset'],
    ]);
    // A guard that refuses ends the lifecycle: the interceptor does not run.
    const user = await security('/admin', { 'x-user': 'bob', 'x-roles': 'editor' });
    expect(user.lifecycle).toEqual([
      ['guard - TokenGuard', 'unset'],
      ['guard - RolesGuard', 'error'],
    ]);
  });

  it('times ClassSerializerInterceptor, then the JSON it gives Express', async () => {
    const response = await fetch(`${url}/account`);
    expect(await response.json()).toEqual({ id: 1, name: 'ada' });
    const profile = await profileOf(response, { storage });
    const { serializations } = profile.collectors['serializer'] as SerializerCollector;
    expect(serializations.map((item) => [item.serializer, item.shape])).toEqual([
      ['class-transformer', 'object of 3 keys'],
      ['JSON.stringify', 'object of 2 keys'],
    ]);
  });

  it("names @nestjs/passport's guard after AuthGuard, not after its random class name", async () => {
    const refused = await security('/me');
    expect(refused.status).toBe(401);
    expect(refused.security.guards).toMatchObject([{ name: 'AuthGuard', decision: 'error' }]);
    const signedIn = await security('/me', { 'x-user': 'ada' });
    expect(signedIn.status).toBe(200);
    expect(signedIn.security).toMatchObject({
      label: 'ada',
      guards: [{ name: 'AuthGuard', decision: 'granted' }],
    });
  });
});

describe("nestjs's Logger", () => {
  const storage = new MemoryStorage();
  let url: string;
  let close: () => Promise<void>;

  class UsersController {
    readonly #logger = new Logger('Users');

    list(): string {
      this.#logger.log('listing users');
      this.#logger.log({ page: 2 });
      // A level the application turned off is not recorded.
      this.#logger.debug('hidden');
      this.#logger.error('could not reach the cache', 'Error: down\n    at cache.js:1:1');
      return 'users';
    }
  }
  Controller()(UsersController);
  Get('users')(
    UsersController.prototype,
    'list',
    Object.getOwnPropertyDescriptor(UsersController.prototype, 'list') as PropertyDescriptor,
  );

  beforeAll(async () => {
    // Nest prints to stdout and stderr itself: kept out of the test's output.
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    class LoggingModule {}
    Module({
      imports: [ProfilerModule.forRoot({ storage, port: 0 })],
      controllers: [UsersController],
    })(LoggingModule);
    // Its own logger: `logger: false` in the other tests turned Nest's global one off. Its
    // levels set apart: NestJS 10's constructor takes no options first.
    const logger = new ConsoleLogger();
    logger.setLogLevels(['log', 'warn', 'error']);
    const app = await NestFactory.create<NestExpressApplication>(LoggingModule, { logger });
    await app.listen(0, '127.0.0.1');
    url = `http://localhost:${(app.getHttpServer().address() as AddressInfo).port}`;
    close = async () => {
      await app.close();
      await getRuntime()?.stop();
      vi.restoreAllMocks();
    };
  });
  afterAll(async () => {
    await close();
  });

  it('records what it prints during a request, with its context, in the logs panel', async () => {
    const response = await fetch(`${url}/users`);
    const profile = await profileOf(response, { storage });
    const { entries } = profile.collectors['logs'] as LogsCollector;
    expect(entries.map((entry) => [entry.level, entry.source, entry.message])).toEqual([
      ['log', 'nestjs', '[Users] listing users'],
      ['log', 'nestjs', '[Users] { page: 2 }'],
      ['error', 'nestjs', '[Users] could not reach the cache\nError: down\n    at cache.js:1:1'],
    ]);
  });
});
