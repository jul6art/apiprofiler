import { describe, expect, it } from 'vitest';
import type { CodeLocation, QueryRecord, SpanRecord } from '../src/index.ts';
import {
  captureBody,
  categoryTimes,
  cookieNames,
  createRedactor,
  diagnose,
  hostName,
  isAllowedRequest,
  parseStack,
  REDACTED,
} from '../src/index.ts';

describe('isAllowedRequest', () => {
  it('accepts local hosts, with or without a port', () => {
    expect(isAllowedRequest({ host: 'localhost:3000' })).toBe(true);
    expect(isAllowedRequest({ host: '127.0.0.1' })).toBe(true);
    expect(isAllowedRequest({ host: '[::1]:8080' })).toBe(true);
  });

  it('refuses other hosts, a missing host, and foreign origins', () => {
    expect(isAllowedRequest({ host: 'evil.test' })).toBe(false);
    expect(isAllowedRequest({})).toBe(false);
    expect(isAllowedRequest({ host: 'localhost', origin: 'http://evil.test' })).toBe(false);
    expect(isAllowedRequest({ host: 'localhost', origin: 'null' })).toBe(false);
    expect(isAllowedRequest({ host: 'localhost', origin: 'not a url' })).toBe(false);
  });

  it('accepts local origins and configured hosts', () => {
    expect(isAllowedRequest({ host: 'localhost:3000', origin: 'http://localhost:5173' })).toBe(
      true,
    );
    expect(isAllowedRequest({ host: 'api:3000' }, ['api'])).toBe(true);
  });

  it('reads the host name of a Host header', () => {
    expect(hostName('Example.test:80')).toBe('example.test');
    expect(hostName('[::1]:80')).toBe('::1');
  });
});

describe('captureBody', () => {
  const redactor = createRedactor();
  const bytes = (text: string) => [Buffer.from(text)];

  it('parses and redacts JSON and form bodies', () => {
    const json = '{"user":"a","password":"p"}';
    expect(
      captureBody(
        { contentType: 'application/json; charset=utf-8', size: json.length, chunks: bytes(json) },
        true,
        1000,
        redactor,
      ),
    ).toEqual({
      contentType: 'application/json; charset=utf-8',
      size: json.length,
      truncated: false,
      value: { user: 'a', password: REDACTED },
    });
    const form = 'user=a&password=p';
    expect(
      captureBody(
        {
          contentType: 'application/x-www-form-urlencoded',
          size: form.length,
          chunks: bytes(form),
        },
        true,
        1000,
        redactor,
      ),
    ).toMatchObject({
      value: { user: 'a', password: REDACTED },
    });
  });

  it('truncates text, and refuses to keep a truncated JSON body', () => {
    expect(
      captureBody(
        { contentType: 'text/plain', size: 10, chunks: bytes('0123456789') },
        true,
        4,
        redactor,
      ),
    ).toMatchObject({
      truncated: true,
      text: '0123',
    });
    expect(
      captureBody(
        { contentType: 'application/json', size: 10, chunks: bytes('{"a":"123"}') },
        true,
        4,
        redactor,
      ),
    ).toMatchObject({
      truncated: true,
      omitted: 'unparsable',
    });
  });

  it('leaves binary bodies out and honours the switch', () => {
    expect(
      captureBody(
        { contentType: 'image/png', size: 3, chunks: bytes('abc') },
        true,
        1000,
        redactor,
      ),
    ).toMatchObject({ omitted: 'binary' });
    expect(
      captureBody(
        { contentType: 'text/plain', size: 3, chunks: bytes('abc') },
        false,
        1000,
        redactor,
      ),
    ).toMatchObject({ omitted: 'disabled' });
  });

  it('reads cookie names', () => {
    expect(cookieNames('a=1; b=2;c')).toEqual(['a', 'b', 'c']);
    expect(cookieNames(undefined)).toEqual([]);
  });
});

describe('parseStack', () => {
  it('parses frames and tells application code apart', () => {
    const stack = [
      'Error: boom',
      '    at handler (/app/src/routes.ts:12:5)',
      '    at async Promise.all (index 0)',
      '    at Layer.handle (/app/node_modules/express/lib/layer.js:95:5)',
      '    at file:///app/src/main.js:3:1',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
    ].join('\n');
    expect(parseStack(stack)).toEqual([
      { file: '/app/src/routes.ts', line: 12, column: 5, function: 'handler', app: true },
      {
        file: '/app/node_modules/express/lib/layer.js',
        line: 95,
        column: 5,
        function: 'Layer.handle',
        app: false,
      },
      { file: '/app/src/main.js', line: 3, column: 1, app: true },
      {
        file: 'node:internal/process/task_queues',
        line: 105,
        column: 5,
        function: 'process.processTicksAndRejections',
        app: false,
      },
    ]);
    expect(parseStack(stack, (file) => file.endsWith('main.js'))[2]?.app).toBe(false);
  });
});

describe('categoryTimes', () => {
  const span = (
    id: string,
    parentId: string | null,
    category: SpanRecord['category'],
    start: number,
    duration: number,
  ): SpanRecord => ({
    id,
    parentId,
    name: id,
    kind: 'internal',
    category,
    start,
    duration,
    status: 'ok',
  });

  it('counts each span without its children, overlapping children once', () => {
    expect(
      categoryTimes([
        span('root', null, 'request', 0, 100),
        span('q1', 'root', 'db', 10, 30),
        span('q2', 'root', 'db', 20, 30),
        span('call', 'root', 'http-client', 60, 20),
      ]),
    ).toEqual({ request: 40, db: 60, 'http-client': 20 });
  });
});

describe('diagnose', () => {
  it('takes no transaction control or session setting for a duplicate or an N+1', () => {
    const query = (id: number, statement: string) => ({
      id,
      system: 'postgresql',
      statement,
      normalized: statement,
      params: [],
      start: id,
      durationMs: 1,
    });
    const transactions = Array.from({ length: 6 }, (_, index) => [
      query(index * 4 + 1, 'BEGIN;'),
      query(index * 4 + 2, `SAVEPOINT s${index}`),
      query(index * 4 + 3, 'RELEASE SAVEPOINT s'),
      query(index * 4 + 4, 'COMMIT;'),
    ]).flat();
    const settings = [
      query(
        100,
        "SET client_min_messages TO warning;SET TIME ZONE INTERVAL '+00:00' HOUR TO MINUTE;",
      ),
      query(
        101,
        "SET client_min_messages TO warning;SET TIME ZONE INTERVAL '+00:00' HOUR TO MINUTE;",
      ),
      query(102, 'START TRANSACTION'),
      query(103, 'START TRANSACTION'),
      query(104, 'ROLLBACK'),
      query(105, 'ROLLBACK'),
    ];
    expect(diagnose({ durationMs: 10, db: { queries: [...transactions, ...settings] } })).toEqual(
      [],
    );
    // A query that only starts with such a word is still one.
    const selects = [query(200, 'SELECT * FROM settings'), query(201, 'SELECT * FROM settings')];
    expect(
      diagnose({ durationMs: 10, db: { queries: selects } }).map((alert) => alert.code),
    ).toEqual(['duplicate-query']);
  });

  describe('below the N+1 threshold', () => {
    const line = (number: number): CodeLocation => ({ file: '/app/orders.js', line: number });
    const orders = (rows: number, start = 0): QueryRecord => ({
      id: 1,
      system: 'postgresql',
      statement: 'SELECT * FROM orders',
      normalized: 'SELECT * FROM orders',
      start,
      durationMs: 2,
      rows,
      origin: line(10),
    });
    // The items of each order, one query each, from line 12 unless told otherwise.
    const items = (
      count: number,
      at: (index: number) => CodeLocation | undefined = () => line(12),
    ) =>
      Array.from({ length: count }, (_, index): QueryRecord => {
        const origin = at(index);
        return {
          id: index + 2,
          system: 'postgresql',
          statement: 'SELECT * FROM items WHERE order_id = $1',
          normalized: 'SELECT * FROM items WHERE order_id = ?',
          params: [index + 1],
          start: 10 + index * 2,
          durationMs: 1,
          rows: 3,
          ...(origin === undefined ? {} : { origin }),
        };
      });
    const alerts = (queries: QueryRecord[]) => diagnose({ durationMs: 50, db: { queries } });

    it('reports a query run once per row of an earlier one, from one line', () => {
      expect(alerts([orders(4), ...items(4)])).toEqual([
        {
          code: 'n+1',
          severity: 'warning',
          message:
            'The same query ran 4 times, once per row of query 1 (4 ms in all): SELECT * FROM items WHERE order_id = ?',
          evidence: {
            query: 'SELECT * FROM items WHERE order_id = ?',
            count: 4,
            totalMs: 4,
            queryIds: [2, 3, 4, 5],
            parentQueryId: 1,
          },
          origin: line(12),
        },
      ]);
    });

    it('starts at two runs', () => {
      expect(alerts([orders(2), ...items(2)]).map(({ code }) => code)).toEqual(['n+1']);
      expect(alerts([orders(1), ...items(1)])).toEqual([]);
    });

    it('needs as many rows as runs, from a query started before the first run', () => {
      expect(alerts([orders(5), ...items(4)])).toEqual([]);
      expect(alerts([orders(3), ...items(4)])).toEqual([]);
      expect(alerts([orders(4, 11), ...items(4)])).toEqual([]);
      // A start is taken once the profiler has handled the span's opening: on a busy machine, the
      // query's start plus its duration can overrun the next start. The order of starts holds.
      expect(
        alerts([{ ...orders(4), durationMs: 11 }, ...items(4)]).map(({ code }) => code),
      ).toEqual(['n+1']);
      expect(alerts(items(4))).toEqual([]);
    });

    it('leaves alone the same lookup made from several lines', () => {
      expect(alerts([orders(2), ...items(2, (index) => line(12 + index))])).toEqual([]);
      expect(
        alerts([orders(2), ...items(2, (index) => (index === 0 ? line(12) : undefined))]),
      ).toEqual([]);
    });

    it('takes runs that do not say where they come from as one line', () => {
      expect(alerts([orders(3), ...items(3, () => undefined)]).map(({ code }) => code)).toEqual([
        'n+1',
      ]);
    });

    it('names the query a group at the threshold loops over, when there is one', () => {
      const [alert] = alerts([orders(5), ...items(5)]);
      expect(alert?.message).toBe(
        'The same query ran 5 times, once per row of query 1 (5 ms in all): SELECT * FROM items WHERE order_id = ?',
      );
      expect(alert?.evidence).toMatchObject({ parentQueryId: 1 });
      const [alone] = alerts([orders(6), ...items(5)]);
      expect(alone?.message).toBe(
        'The same query ran 5 times (5 ms in all): SELECT * FROM items WHERE order_id = ?',
      );
      expect(alone?.evidence).not.toHaveProperty('parentQueryId');
    });
  });

  it('reports duplicates, event loop blocks, overhead and deprecations in a stable order', () => {
    const query = {
      system: 'mysql',
      statement: 'SELECT 1',
      normalized: 'SELECT ?',
      start: 0,
      durationMs: 1,
    };
    const alerts = diagnose({
      durationMs: 100,
      db: {
        queries: [
          { ...query, id: 1, params: [1] },
          { ...query, id: 2, params: [1] },
        ],
      },
      logs: {
        entries: [
          {
            level: 'deprecation',
            message: 'Buffer() is deprecated',
            source: 'process',
            start: 0,
            code: 'DEP0005',
          },
        ],
      },
      performance: {
        memory: { heapUsedStart: 0, heapUsedEnd: 0, rss: 0 },
        eventLoop: { maxDelayMs: 80, blocks: [{ start: 5, durationMs: 80, openSpans: ['s1'] }] },
        profilerTimeMs: 20,
        categories: {},
      },
      exception: {
        errors: [
          {
            name: 'Error',
            message: 'lost',
            stack: '',
            frames: [{ file: '/app/a.js', line: 1, app: true }],
            source: 'unhandled-rejection',
            start: 0,
          },
        ],
      },
    });
    expect(alerts.map((alert) => alert.code)).toEqual([
      'duplicate-query',
      'event-loop-blocked',
      'profiler-overhead',
      'unhandled-rejection',
      'deprecation',
    ]);
    expect(alerts[3]?.origin).toEqual({ file: '/app/a.js', line: 1 });
    expect(alerts[4]?.message).toBe('1 deprecation was reported.');
  });
});
