import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { otelMode } from '../src/otel/attach.ts';
import type { Runtime } from '../src/runtime.ts';

describe('otelMode', () => {
  let root: string;
  const runtime = (): Runtime => ({ projectRoot: root }) as Runtime;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'apiprofiler-otel-'));
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('brings its own SDK to a project that has none', async () => {
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { express: '^5' } }),
    );
    expect(otelMode(runtime(), {})).toBe('own');
  });

  it("joins the SDK of a project that has one, Sentry's included", async () => {
    for (const name of ['@opentelemetry/sdk-node', '@sentry/node']) {
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ dependencies: { [name]: '*' } }),
      );
      expect(otelMode(runtime(), {})).toBe('attach');
    }
  });

  it('does what APIPROFILER_OTEL says', () => {
    expect(otelMode(runtime(), { APIPROFILER_OTEL: 'off' })).toBe('off');
    expect(otelMode(runtime(), { APIPROFILER_OTEL: 'own' })).toBe('own');
  });
});
