import { createRequire } from 'node:module';
import type { TranslationCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { watchI18next } from '../src/i18next.ts';
import { I18nextInstrumentation } from '../src/otel/i18next.ts';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { listen, waitForProfile } from './helpers.ts';

interface I18n {
  t(key: string | string[], options?: object): string;
  init(options: object): Promise<unknown>;
  createInstance(): I18n;
}

const require = createRequire(import.meta.url);
const storage = new MemoryStorage();
let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;

beforeAll(async () => {
  runtime = start({ storage, port: 7421 }) as Runtime;
  const i18next = (require('i18next') as I18n).createInstance();
  watchI18next(i18next);
  await i18next.init({
    lng: 'fr',
    fallbackLng: 'en',
    resources: {
      en: { translation: { hello: 'Hello', bye: 'Bye' } },
      fr: { translation: { hello: 'Bonjour' } },
    },
  });
  // An instance the watched one creates is watched too.
  const other = i18next.createInstance();
  await other.init({ lng: 'nl', resources: { nl: { translation: { hello: 'Hallo' } } } });
  app = await listen((request, response) => {
    const texts =
      request.url === '/other'
        ? [other.t('hello')]
        : [i18next.t('hello'), i18next.t('hello'), i18next.t('bye'), i18next.t('cart.empty')];
    response.end(texts.join(' | '));
  });
});

afterAll(async () => {
  await app.close();
  await runtime.stop();
});

async function translationOf(path: string) {
  const response = await fetch(`${app.url}${path}`);
  const text = await response.text();
  const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
  return { text, profile, translation: profile.collectors['translation'] as TranslationCollector };
}

describe('the translation panel', () => {
  it('lists the keys found, fallen back and missing, the missing first', async () => {
    const { text, profile, translation } = await translationOf('/');
    expect(text).toBe('Bonjour | Bonjour | Bye | cart.empty');
    expect(translation.locale).toBe('fr');
    expect(
      translation.messages.map((message) => [
        message.status,
        message.key,
        message.locale,
        message.usedLocale,
        message.count,
      ]),
    ).toEqual([
      ['missing', 'cart.empty', 'fr', undefined, 1],
      ['fallback', 'bye', 'fr', 'en', 1],
      ['found', 'hello', 'fr', undefined, 2],
    ]);
    expect(profile.summary.counts).toMatchObject({ translations: 3, missingTranslations: 1 });
    // Under the load of the whole suite, profiler-overhead may come too.
    expect(profile.alerts.find((alert) => alert.code === 'missing-translation')).toMatchObject({
      evidence: { keys: ['cart.empty'], locales: ['fr'] },
    });
  });

  it('follows the instances an instance creates', async () => {
    const { text, translation } = await translationOf('/other');
    expect(text).toBe('Hallo');
    expect(translation.messages).toMatchObject([{ status: 'found', key: 'hello', locale: 'nl' }]);
  });

  it('is put on i18next by the preload, when the application loads it', () => {
    const exports = { default: { t: () => 'x', createInstance: () => ({ t: () => 'y' }) } } as {
      default: { t: () => string; createInstance: () => { t: () => string } };
      t?: unknown;
    };
    const original = exports.default.t;
    exports.t = original;
    const [definition] = new I18nextInstrumentation().getModuleDefinitions();
    definition?.patch?.(exports as unknown as Record<string, unknown>);
    expect(exports.default.t).not.toBe(original);
    // The ES module's own `t` becomes the watched one.
    expect(exports.t).toBe(exports.default.t);
    expect(exports.default.createInstance().t()).toBe('y');
  });
});
