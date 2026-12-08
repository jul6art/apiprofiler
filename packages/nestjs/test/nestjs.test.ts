import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { MemoryStorage } from '@apiprofiler/core';
import { getRuntime } from '@apiprofiler/node';
import { adapterSuite } from '@apiprofiler/test-suite';
import { Body, Controller, Get, Module, Param, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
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

adapterSuite({
  framework: 'nestjs',
  routesFile: fileURLToPath(import.meta.url),
  handlerNames: false,
  async start({ storage, port }: { storage: MemoryStorage; port: number }) {
    class AppModule {}
    Module({
      imports: [ProfilerModule.forRoot({ storage, port })],
      controllers: [UsersController],
    })(AppModule);
    const app = await NestFactory.create(AppModule, { logger: false });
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
