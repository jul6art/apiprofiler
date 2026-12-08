import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { MemoryStorage } from '@apiprofiler/core';
import { getRuntime } from '@apiprofiler/node';
import { adapterSuite } from '@apiprofiler/test-suite';
import type { PipeTransform } from '@nestjs/common';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Module,
  Param,
  Post,
  Render,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ProfilerModule } from '../src/index.ts';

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
