import 'reflect-metadata';
import { ProfilerModule } from '@apiprofiler/nestjs';
import { Controller, Get, Module, Param } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { orderById, orders, ready } from './orders.mjs';

// Decorators applied as functions: plain JavaScript has no decorator syntax.
class OrdersController {
  listOrders() {
    return orders;
  }

  showOrder(id) {
    return orderById(id);
  }
}
Controller('api/orders')(OrdersController);
const method = (name) => [
  OrdersController.prototype,
  name,
  Object.getOwnPropertyDescriptor(OrdersController.prototype, name),
];
Get()(...method('listOrders'));
Get(':id')(...method('showOrder'));
Param('id')(OrdersController.prototype, 'showOrder', 0);

class AppModule {}
Module({ imports: [ProfilerModule.forRoot()], controllers: [OrdersController] })(AppModule);

const app = await NestFactory.create(AppModule, { logger: false });
const port = Number(process.env.PORT ?? 3000);
await app.listen(port, '127.0.0.1');
ready('nestjs', port);
