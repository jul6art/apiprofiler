import type { Profile, RequestCollector } from '@apiprofiler/core';
import { emptyCounts } from '@apiprofiler/core';
import { describe, expect, it } from 'vitest';
import {
  agentMarkdown,
  bodyText,
  curlOf,
  fetchOf,
  formatSql,
  httpieOf,
  logsText,
  plainValue,
  queryRows,
  runnableSql,
  stackText,
} from '../src/client/formats.ts';

const request: RequestCollector = {
  method: 'POST',
  url: '/api/orders?page=2',
  path: '/api/orders',
  query: { page: '2' },
  headers: {
    host: 'localhost:3000',
    'content-type': 'application/json',
    authorization: '[redacted]',
    'content-length': '30',
    traceparent: 'x',
  },
  cookies: [],
  body: {
    contentType: 'application/json',
    size: 30,
    truncated: false,
    value: { customer: "O'Brien", total: 42 },
  },
};

describe('SQL', () => {
  it('writes the parameters into the query', () => {
    expect(runnableSql('SELECT * FROM t WHERE a = $1 AND b = $2 AND c = $1', ['x', 2])).toBe(
      "SELECT * FROM t WHERE a = 'x' AND b = 2 AND c = 'x'",
    );
    expect(runnableSql("SELECT '?' AS q, ? AS a, ? AS b", [null, true])).toBe(
      "SELECT '?' AS q, NULL AS a, TRUE AS b",
    );
    expect(runnableSql('UPDATE u SET name = ? WHERE id = ?', ["l'a", '[redacted]'])).toBe(
      "UPDATE u SET name = 'l''a' WHERE id = '[redacted]'",
    );
    expect(runnableSql('SELECT $3', [1])).toBe('SELECT $3');
  });

  it('puts each clause on its own line', () => {
    expect(
      formatSql('select * from items  where order_id = $1 and done = false order by id limit 5'),
    ).toBe('select *\nfrom items\nwhere order_id = $1\n  and done = false\norder by id\nlimit 5');
  });
});

describe('replaying a request', () => {
  it('as cURL, without the headers that do not replay', () => {
    expect(curlOf(request)).toBe(
      [
        "curl -i -X POST 'http://localhost:3000/api/orders?page=2'",
        "  -H 'content-type: application/json'",
        "  -H 'authorization: [redacted]'",
        `  --data '{\n  "customer": "O'\\''Brien",\n  "total": 42\n}'`,
      ].join(' \\\n'),
    );
  });

  it('as fetch() and HTTPie', () => {
    expect(fetchOf(request)).toContain(
      'await fetch("http://localhost:3000/api/orders?page=2", {\n  method: "POST",',
    );
    expect(httpieOf(request)).toMatch(
      /^printf %s '.*' \| http POST 'http:\/\/localhost:3000\/api\/orders\?page=2'/s,
    );
  });

  it('re-encodes a form body', () => {
    expect(
      bodyText({
        contentType: 'application/x-www-form-urlencoded',
        size: 9,
        truncated: false,
        value: { a: '1', b: ['2', '3'] },
      }),
    ).toBe('a=1&b=2&b=3');
  });
});

describe('logs, stacks and agents', () => {
  it('writes log lines as text', () => {
    expect(
      logsText([
        { level: 'warn', message: 'careful', source: 'console', start: 1.5 },
        { level: 'deprecation', message: 'old API', source: 'process', start: 12, code: 'DEP0005' },
      ]),
    ).toBe('+1.5 ms WARN [console] careful\n+12.0 ms DEPRECATION [process] DEP0005: old API');
  });

  const error = {
    name: 'TypeError',
    message: 'boom',
    stack: 'TypeError: boom\n    at handler (/app/a.js:3:1)',
    frames: [{ file: '/app/a.js', line: 3, column: 1, function: 'handler', app: true }],
    snippet: {
      file: '/app/a.js',
      firstLine: 2,
      line: 3,
      lines: ['const a = 1;', 'throw new TypeError("boom");'],
    },
    cause: { name: 'Error', message: 'root', stack: 'Error: root', frames: [] },
  };

  it('copies a stack with its causes', () => {
    expect(stackText(error)).toBe(
      'TypeError: boom\n    at handler (/app/a.js:3:1)\n\nCaused by: Error: root',
    );
  });

  it('writes Markdown an agent can act on', () => {
    const profile = {
      token: 'mxev1pco8pkpfj',
      type: 'request',
      summary: {
        method: 'GET',
        url: '/fail',
        status: 500,
        route: '/fail',
        handler: 'fail',
        counts: emptyCounts(),
        alerts: [],
      },
    } as unknown as Profile;
    const markdown = agentMarkdown(profile, error);
    expect(markdown).toContain('## TypeError: boom');
    expect(markdown).toContain('- Request: GET /fail → 500');
    expect(markdown).toContain('- Profile: mxev1pco8pkpfj');
    expect(markdown).toContain('- Thrown at: /app/a.js:3 in handler');
    expect(markdown).toContain('>    3 | throw new TypeError("boom");');
    expect(markdown).toContain('Caused by Error: root');
  });

  it('turns a serialized value into plain JSON', () => {
    expect(
      plainValue({
        t: 'object',
        props: {
          a: { t: 'array', items: [1, { t: 'undefined' }] },
          p: { t: 'redacted' },
          m: { t: 'map', entries: [['k', 'v']] },
        },
      }),
    ).toEqual({ a: [1, null], p: '[redacted]', m: { k: 'v' } });
  });
});

describe('queryRows', () => {
  const query = (id: number, normalized: string, system = 'postgresql') => ({
    id,
    system,
    statement: normalized,
    normalized,
    start: id,
    durationMs: 1,
  });

  it('folds every run of an N+1 into one line, past the 50 ids of its evidence', () => {
    const runs = Array.from({ length: 120 }, (_, index) =>
      query(index + 2, 'SELECT * FROM items WHERE order_id = ?'),
    );
    const queries = [
      query(1, 'SELECT * FROM orders'),
      ...runs,
      query(122, 'SELECT * FROM items WHERE order_id = ?', 'mysql'),
      query(123, 'SELECT count(*) FROM orders'),
    ];
    const alerts = [
      {
        code: 'n+1' as const,
        severity: 'warning' as const,
        message: '',
        evidence: { queryIds: runs.slice(0, 50).map((run) => run.id) },
      },
      {
        code: 'slow-query' as const,
        severity: 'warning' as const,
        message: '',
        evidence: { queryId: 123 },
      },
    ];
    const rows = queryRows(alerts, queries);
    expect(
      rows.map((row) => [row.queries.map((item) => item.id)[0], row.queries.length, row.alerts]),
    ).toEqual([
      [1, 1, []],
      [2, 120, ['n+1']],
      // The same text on another database is another query.
      [122, 1, []],
      [123, 1, ['slow-query']],
    ]);
  });
});
