import { describe, expect, it } from 'vitest';
import type { DbCollector, LogsCollector, RequestCollector } from '../src/index.ts';
import { isProfileToken, REDACTED } from '../src/index.ts';
import { APP, createTestRecorder } from './helpers.ts';

describe('Recorder', () => {
  it('neither collects nor writes the panels turned off', async () => {
    const { recorder, storage } = createTestRecorder({ disabledCollectors: ['db', 'security'] });
    const profile = recorder.open({ type: 'request' });
    profile.setRequest({ method: 'GET', url: '/orders', headers: {} });
    profile.addQuery({ system: 'postgresql', statement: 'SELECT 1', startTime: 0, durationMs: 1 });
    profile.setUser({ id: 7, username: 'ada' });
    profile.addLog({ level: 'warn', message: 'kept', source: 'console' });
    profile.setResponse({ status: 200, headers: {} });
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    expect(stored?.collectors['db']).toBeUndefined();
    expect(stored?.collectors['security']).toBeUndefined();
    expect(stored?.collectors['logs']).toMatchObject({ entries: [{ message: 'kept' }] });
    expect(stored?.summary.counts.queries).toBe(0);
    expect(stored?.summary.user).toBeUndefined();
    expect(stored?.collectors['request']).toBeDefined();
  });

  it('counts the queries of its Server-Timing in plain English', () => {
    const { recorder } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    profile.addQuery({ system: 'postgresql', statement: 'SELECT 1', startTime: 0, durationMs: 1 });
    expect(profile.timings().parts).toEqual([
      { name: 'db', durationMs: 1, description: '1 query' },
    ]);
    profile.addQuery({ system: 'postgresql', statement: 'SELECT 2', startTime: 1, durationMs: 2 });
    expect(profile.timings().parts).toEqual([
      { name: 'db', durationMs: 3, description: '2 queries' },
    ]);
  });

  it('writes a request profile with its summary, after the current tick', async () => {
    const { recorder, storage, clock } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    expect(isProfileToken(profile.token)).toBe(true);

    profile.setRequest({
      method: 'GET',
      url: '/api/orders?page=2&token=secret',
      headers: { host: 'localhost', authorization: 'Bearer x', cookie: 'sid=1; theme=dark' },
      ip: '127.0.0.1',
    });
    profile.setRoute('/api/orders', 'OrdersController.list', { id: '1' });
    clock.now += 184;
    profile.setResponse({ status: 200, headers: { 'content-type': 'application/json' } });
    profile.end();

    expect(await storage.list()).toEqual([]);
    await recorder.flush();

    const stored = await storage.read(profile.token);
    expect(stored).toMatchObject({
      token: profile.token,
      schemaVersion: 1,
      type: 'request',
      traceId: null,
      parentToken: null,
      startedAt: '2026-12-08T10:00:01.000Z',
      durationMs: 184,
      app: APP,
      summary: {
        method: 'GET',
        url: `/api/orders?page=2&token=${REDACTED}`,
        status: 200,
        route: '/api/orders',
        handler: 'OrdersController.list',
        ip: '127.0.0.1',
        alerts: [],
      },
    });
    const request = stored?.collectors['request'] as RequestCollector;
    expect(request.path).toBe('/api/orders');
    expect(request.query).toEqual({ page: '2', token: REDACTED });
    expect(request.headers['authorization']).toBe(REDACTED);
    expect(request.cookies).toEqual(['sid', 'theme']);
    expect(request.params).toEqual({ id: '1' });
    expect(request.response?.status).toBe(200);
  });

  it('counts queries, calls, logs and raises the alerts on close', async () => {
    const { recorder, storage, clock } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    for (let id = 1; id <= 5; id++) {
      profile.addQuery({
        system: 'postgresql',
        statement: `SELECT * FROM items WHERE order_id = ${id}`,
        startTime: clock.now,
        durationMs: 2,
      });
    }
    profile.addQuery({
      system: 'postgresql',
      statement: 'UPDATE users SET password = $1 WHERE id = $2',
      params: ['p', 7],
      startTime: clock.now,
      durationMs: 150,
    });
    profile.addHttpCall({
      method: 'GET',
      url: 'https://api.test/x?apikey=k',
      status: 200,
      startTime: clock.now,
      durationMs: 30,
    });
    profile.addLog({ level: 'error', message: 'boom', source: 'console' });
    profile.addLog({
      level: 'warn',
      message: 'careful',
      source: 'console',
      context: [{ password: 'p' }],
    });
    clock.now += 200;
    profile.end();
    await recorder.flush();

    const stored = await storage.read(profile.token);
    expect(stored?.summary.counts).toEqual({
      queries: 6,
      queryTimeMs: 160,
      httpCalls: 1,
      httpCallTimeMs: 30,
      logErrors: 1,
      logWarnings: 1,
      exceptions: 0,
      dumps: 0,
      cacheCalls: 0,
      messages: 0,
      mails: 0,
    });
    expect(stored?.summary.alerts).toEqual(['n+1', 'slow-query', 'error-log']);
    const db = stored?.collectors['db'] as DbCollector;
    expect(db.queries[5]?.params).toEqual([REDACTED, 7]);
    expect(db.queries[0]?.normalized).toBe('SELECT * FROM items WHERE order_id = ?');
    const logs = stored?.collectors['logs'] as LogsCollector;
    expect(logs.entries[1]?.context).toEqual([
      { t: 'object', props: { password: { t: 'redacted' } } },
    ]);
    expect(
      (stored?.collectors['httpClient'] as { calls: { url: string }[] } | undefined)?.calls[0]?.url,
    ).toBe(`https://api.test/x?apikey=${REDACTED}`);
  });

  it('waits for open spans, but not beyond the settle timeout', async () => {
    const { recorder, storage } = createTestRecorder({ settleTimeoutMs: 20 });
    const waiting = recorder.open({ type: 'request' });
    waiting.spanStarted();
    waiting.end();
    expect(waiting.state).toBe('ending');
    waiting.addLog({ level: 'info', message: 'late but in time', source: 'console' });
    waiting.spanEnded();
    expect(waiting.state).toBe('closed');

    const stuck = recorder.open({ type: 'request' });
    stuck.spanStarted();
    stuck.end();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(stuck.state).toBe('closed');
    await recorder.flush();
    expect((await storage.list()).map((header) => header.token)).toEqual([
      stuck.token,
      waiting.token,
    ]);
    expect(recorder.active.size).toBe(0);
  });

  it('ignores data recorded after the profile is closed', async () => {
    const { recorder, storage } = createTestRecorder();
    const profile = recorder.open({ type: 'job', name: 'send-mail' });
    profile.end();
    profile.addLog({ level: 'error', message: 'too late', source: 'console' });
    await recorder.flush();
    const stored = await storage.read(profile.token);
    expect(stored?.summary).toMatchObject({ name: 'send-mail', counts: { logErrors: 0 } });
  });

  it('drops what is beyond the limits and says so', async () => {
    const { recorder, storage } = createTestRecorder({ limits: { logs: 2 } });
    const profile = recorder.open({ type: 'request' });
    for (let index = 0; index < 5; index++)
      profile.addLog({ level: 'info', message: `${index}`, source: 'console' });
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    expect((stored?.collectors['logs'] as LogsCollector | undefined)?.dropped).toBe(3);
    expect(stored?.summary.incomplete).toBe(true);
    expect(stored?.alerts.find((alert) => alert.code === 'incomplete')?.message).toBe(
      'Entries were left out of this profile: 3 in logs.',
    );
  });

  it('keeps the header and drops the data when too many profiles wait', async () => {
    const { recorder, storage } = createTestRecorder({ maxPendingWrites: 1 });
    const first = recorder.open({ type: 'request' });
    const second = recorder.open({ type: 'request' });
    second.addLog({ level: 'info', message: 'heavy', source: 'console' });
    first.end();
    second.end();
    await recorder.flush();
    const stored = await storage.read(second.token);
    expect(stored?.summary.incomplete).toBe(true);
    expect(stored?.collectors).toEqual({});
    expect(stored?.alerts[0]?.code).toBe('incomplete');
    expect((await storage.read(first.token))?.summary.incomplete).toBeUndefined();
  });

  it('records an error object once per profile', async () => {
    const { recorder, storage } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    const error = new Error('once');
    const record = {
      name: 'Error',
      message: 'once',
      stack: '',
      frames: [],
      source: 'handler' as const,
    };
    profile.addException(record, error);
    profile.addException(record, error);
    profile.end();
    await recorder.flush();
    expect((await storage.read(profile.token))?.summary.counts.exceptions).toBe(1);
  });

  it('finishes and writes every profile synchronously when the process dies', async () => {
    const { recorder, storage } = createTestRecorder();
    const open = recorder.open({ type: 'request' });
    const ended = recorder.open({ type: 'request' });
    ended.end();
    recorder.finishAllSync();
    expect(open.state).toBe('closed');
    expect((await storage.list()).length).toBe(2);
  });

  it('reports the errors of the storage instead of throwing', async () => {
    const { recorder, errors } = createTestRecorder({
      storage: {
        write: async () => {
          throw new Error('disk full');
        },
        read: async () => undefined,
        readHeader: async () => undefined,
        list: async () => [],
        prune: async () => 0,
        clear: async () => {},
      },
    });
    recorder.open({ type: 'request' }).end();
    await recorder.flush();
    expect(errors).toHaveLength(1);
  });

  it('stores spans relative to the profile start, with their attributes cleaned', async () => {
    const { recorder, storage, clock } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    profile.addSpan({
      id: 'a',
      parentId: null,
      name: 'GET /',
      kind: 'server',
      category: 'request',
      startTime: clock.now,
      durationMs: 10,
      status: 'ok',
      attributes: {
        'http.route': '/',
        'user.password': 'p',
        'apiprofiler.token': 'x',
        nested: { no: 1 },
      },
    });
    profile.addSpan({
      id: 'b',
      parentId: 'a',
      name: 'SELECT',
      kind: 'client',
      category: 'db',
      startTime: clock.now + 2,
      durationMs: 6,
      status: 'ok',
    });
    clock.now += 10;
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    expect(stored?.spans.map((span) => [span.id, span.start, span.duration])).toEqual([
      ['a', 0, 10],
      ['b', 2, 6],
    ]);
    expect(stored?.spans[0]?.attributes).toEqual({ 'http.route': '/', 'user.password': REDACTED });
    expect(
      (stored?.collectors['performance'] as { categories: unknown } | undefined)?.categories,
    ).toEqual({
      request: 4,
      db: 6,
    });
  });

  it('serializes dumps and custom entries', async () => {
    const { recorder, storage } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    profile.addDump(new Map([['a', 1]]), { file: '/app/x.ts', line: 3 }, 'map');
    profile.record('flags', { flag: 'beta', value: true, secret: 's' });
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    expect(stored?.collectors['dump']).toMatchObject({
      dumps: [
        {
          value: { t: 'map', entries: [['a', 1]] },
          origin: { file: '/app/x.ts', line: 3 },
          label: 'map',
        },
      ],
    });
    expect(stored?.collectors['flags']).toEqual({
      entries: [{ flag: 'beta', value: true, secret: REDACTED }],
    });
    expect(stored?.summary.counts.dumps).toBe(1);
  });

  it('records an error seen twice, by an adapter and in a span, once', async () => {
    const { recorder, storage } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    const frames = [{ file: '/app/a.js', line: 3, app: true }];
    profile.addException(
      { name: 'Error', message: 'twice', stack: 'a', frames, source: 'handler' },
      new Error('twice'),
    );
    profile.addException({ name: 'Error', message: 'twice', stack: 'b', frames, source: 'span' });
    // A string thrown: named string by the adapter, Error by the span's exception event.
    profile.addException(
      { name: 'string', message: 'plain', stack: '', frames: [], source: 'handler' },
      'plain',
    );
    profile.addException({
      name: 'Error',
      message: 'plain',
      stack: '',
      frames: [],
      source: 'span',
    });
    profile.end();
    await recorder.flush();
    expect((await storage.read(profile.token))?.summary.counts.exceptions).toBe(2);
  });

  it('counts as overhead only the time spent before the response, above a floor', async () => {
    let now = 0;
    const { recorder, storage } = createTestRecorder({
      now: () => now,
      thresholds: { profilerWarmUpProfiles: 0 },
    });
    const fast = recorder.open({ type: 'request' });
    fast.addProfilerTime(1);
    now = 2;
    fast.end();
    const slow = recorder.open({ type: 'request' });
    slow.addProfilerTime(3);
    slow.stopTiming();
    slow.addProfilerTime(100);
    now = 12;
    slow.end();
    await recorder.flush();
    expect((await storage.read(fast.token))?.summary.alerts).toEqual([]);
    const stored = await storage.read(slow.token);
    expect(stored?.summary.alerts).toEqual(['profiler-overhead']);
    expect(stored?.alerts[0]?.message).toBe('The profiler took 3 ms of this 10 ms profile.');
  });

  it('does not report the overhead of the first profiles of a process', async () => {
    let now = 0;
    const { recorder, storage } = createTestRecorder({ now: () => now });
    const tokens: string[] = [];
    for (let index = 0; index < 4; index++) {
      const profile = recorder.open({ type: 'request' });
      profile.addProfilerTime(5);
      now += 10;
      profile.end();
      tokens.push(profile.token);
    }
    await recorder.flush();
    const alerts = await Promise.all(
      tokens.map(async (token) => (await storage.read(token))?.summary.alerts),
    );
    expect(alerts).toEqual([[], [], [], ['profiler-overhead']]);
  });

  it('records cache calls, messages, mails, renders and refused inputs, and counts them', async () => {
    const { recorder, storage, clock } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    profile.addCacheCall({
      system: 'redis',
      operation: 'get',
      statement: 'get user:7',
      startTime: clock.now,
      durationMs: 1,
    });
    profile.addMessage({
      system: 'kafka',
      operation: 'send',
      destination: 'orders',
      startTime: clock.now,
      durationMs: 2,
    });
    profile.addMail({
      to: ['ada@example.test'],
      subject: 'Welcome',
      html: '<p>Hi</p>',
      startTime: clock.now,
      durationMs: 3,
    });
    profile.addRender({ template: 'home', startTime: clock.now, durationMs: 4, keys: ['user'] });
    profile.addValidationFailure({
      source: 'fastify',
      location: 'body',
      errors: [{ path: '/email', message: 'must match format "email"', keyword: 'format' }],
    });
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    expect(stored?.summary.counts).toMatchObject({ cacheCalls: 1, messages: 1, mails: 1 });
    expect(stored?.collectors['cache']).toEqual({
      calls: [
        { system: 'redis', operation: 'get', statement: 'get user:7', start: 0, durationMs: 1 },
      ],
    });
    expect(stored?.collectors['messages']).toMatchObject({
      messages: [{ system: 'kafka', destination: 'orders' }],
    });
    expect(stored?.collectors['mails']).toMatchObject({
      mails: [{ to: ['ada@example.test'], cc: [], bcc: [], subject: 'Welcome', attachments: [] }],
    });
    expect(stored?.collectors['views']).toEqual({
      renders: [{ template: 'home', start: 0, durationMs: 4, keys: ['user'] }],
    });
    expect(stored?.collectors['validation']).toMatchObject({
      failures: [{ source: 'fastify', location: 'body', errors: [{ path: '/email' }] }],
    });
  });

  it('records the guards and strategies of a request, with or without a user', async () => {
    const { recorder, storage, clock } = createTestRecorder();
    const anonymous = recorder.open({ type: 'request' });
    anonymous.addAuthStrategy('jwt');
    anonymous.addAuthStrategy('jwt');
    anonymous.addGuardDecision({
      name: 'JwtAuthGuard',
      decision: 'error',
      startTime: clock.now + 2,
      durationMs: 1.5,
      error: 'UnauthorizedException: Unauthorized',
    });
    anonymous.end();
    const signedIn = recorder.open({ type: 'request' });
    signedIn.setUser({ username: 'ada', roles: ['admin'] });
    signedIn.addGuardDecision({
      name: 'RolesGuard',
      decision: 'denied',
      startTime: 0,
      durationMs: 0,
    });
    signedIn.end();
    await recorder.flush();
    const first = await storage.read(anonymous.token);
    expect(first?.collectors['security']).toEqual({
      roles: [],
      strategies: ['jwt'],
      guards: [
        {
          name: 'JwtAuthGuard',
          decision: 'error',
          start: 2,
          durationMs: 1.5,
          error: 'UnauthorizedException: Unauthorized',
        },
      ],
    });
    expect(first?.summary.user).toBeUndefined();
    const second = await storage.read(signedIn.token);
    expect(second?.collectors['security']).toMatchObject({
      label: 'ada',
      roles: ['admin'],
      guards: [{ name: 'RolesGuard', decision: 'denied' }],
    });
    expect(second?.summary.user).toBe('ada');
  });

  it('adds the migrations panel of the process, and alerts while some are pending', async () => {
    const source = {
      tool: 'prisma' as const,
      directory: 'prisma/migrations',
      applied: 3,
      pending: ['20261208000000_orders'],
      checkedAt: '2026-12-08T10:00:00.000Z',
    };
    const { recorder, storage } = createTestRecorder({ migrations: () => ({ sources: [source] }) });
    const profile = recorder.open({ type: 'request' });
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    expect(stored?.collectors['migrations']).toEqual({ sources: [source] });
    expect(stored?.alerts).toMatchObject([
      { code: 'pending-migrations', evidence: { pending: ['20261208000000_orders'] } },
    ]);
  });

  it('writes the newer panels only when they have something to show', async () => {
    const { recorder, storage } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    expect(Object.keys(stored?.collectors ?? {}).sort()).toEqual([
      'db',
      'dump',
      'exception',
      'httpClient',
      'logs',
      'performance',
    ]);
  });
});
