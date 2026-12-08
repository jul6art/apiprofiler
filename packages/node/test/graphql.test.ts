import type { GraphqlCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import {
  GraphQLInt,
  GraphQLList,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  graphql,
} from 'graphql17';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { maskValues } from '../src/graphql.ts';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { listen, waitForProfile } from './helpers.ts';

// Six orders, each with a customer read by a resolver of its own: a loop.
const Customer = new GraphQLObjectType({
  name: 'Customer',
  fields: { name: { type: GraphQLString } },
});
const Order = new GraphQLObjectType({
  name: 'Order',
  fields: {
    id: { type: GraphQLInt },
    customer: {
      type: Customer,
      resolve: async (order: { id: number }) => ({ name: `customer ${order.id}` }),
    },
  },
});
const schema = new GraphQLSchema({
  query: new GraphQLObjectType({
    name: 'Query',
    fields: {
      orders: {
        type: new GraphQLList(Order),
        args: { status: { type: GraphQLString } },
        resolve: () => [1, 2, 3, 4, 5, 6].map((id) => ({ id })),
      },
    },
  }),
});

const storage = new MemoryStorage();
let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;

beforeAll(async () => {
  runtime = start({ storage, port: 7413 }) as Runtime;
  app = await listen(async (_request, response) => {
    const result = await graphql({
      schema,
      source: 'query Orders { orders(status: "paid") { id customer { name } } }',
    });
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(result));
  });
});

afterAll(async () => {
  await app.close();
  await runtime.stop();
});

describe('GraphQL.js 17, on its tracing channels', () => {
  it('records the operations and the resolvers, and flags a resolver run in a loop', async () => {
    const response = await fetch(app.url);
    expect(await response.json()).toMatchObject({ data: { orders: { length: 6 } } });
    const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
    const graphqlPanel = profile.collectors['graphql'] as GraphqlCollector;
    expect(graphqlPanel.operations).toMatchObject([
      {
        type: 'query',
        name: 'Orders',
        document: 'query Orders { orders(status: "*") { id customer { name } } }',
        errors: [],
      },
    ]);
    expect(graphqlPanel.resolvers.map((resolver) => resolver.field)).toEqual([
      'Query.orders',
      ...Array(6).fill('Order.customer'),
    ]);
    expect(graphqlPanel.resolvers[1]).toMatchObject({
      path: 'orders.0.customer',
      returnType: 'Customer',
    });
    expect(profile.alerts).toContainEqual(
      expect.objectContaining({
        code: 'resolver-loop',
        evidence: expect.objectContaining({ field: 'Order.customer', count: 6 }),
      }),
    );
  });
});

describe('maskValues', () => {
  it('masks the string values of a document', () => {
    expect(maskValues('mutation { login(user: "ada", password: "p\\"w") { token } }')).toBe(
      'mutation { login(user: "*", password: "*") { token } }',
    );
    expect(maskValues('{ note(text: """two\nlines""") }')).toBe('{ note(text: "*") }');
  });
});
