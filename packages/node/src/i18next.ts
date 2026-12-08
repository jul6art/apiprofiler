import type { TranslationInput } from '@apiprofiler/core';
import { getRuntime } from './runtime.ts';

const WATCHED = Symbol.for('apiprofiler.i18next');

interface I18n {
  t: (...args: unknown[]) => unknown;
  language?: string;
  options?: { defaultNS?: unknown };
  translator?: {
    resolve?: (
      keys: unknown,
      options?: unknown,
    ) => { res?: unknown; usedKey?: unknown; usedLng?: unknown; usedNS?: unknown } | undefined;
  };
  createInstance?: (...args: unknown[]) => unknown;
  cloneInstance?: (...args: unknown[]) => unknown;
  [WATCHED]?: true;
}

/**
 * Lists in the translation panel the keys an i18next instance translates: found, fallen back to
 * another locale, or missing. The preload does it for i18next's instances; call it for an
 * instance made before the profiler started. i18next binds `t` to its instance: the instance's
 * own is wrapped, and the instances it creates after.
 */
export function watchI18next(instance: unknown): void {
  const i18n = instance as I18n | null;
  if (i18n === null || typeof i18n !== 'object' || typeof i18n.t !== 'function') return;
  if (i18n[WATCHED] === true) return;
  Object.defineProperty(i18n, WATCHED, { value: true });
  const t = i18n.t;
  i18n.t = function t$(this: unknown, ...args: unknown[]): unknown {
    const result = t.apply(this, args);
    const runtime = getRuntime();
    const profile = runtime?.currentProfile();
    if (runtime !== undefined && profile !== undefined) {
      try {
        const input = translation(i18n, args);
        if (input !== undefined) profile.addTranslation(input);
      } catch (error) {
        runtime.reportError(error);
      }
    }
    return result;
  };
  for (const name of ['createInstance', 'cloneInstance'] as const) {
    const create = i18n[name];
    if (typeof create !== 'function') continue;
    i18n[name] = function create$(this: unknown, ...args: unknown[]): unknown {
      const created = create.apply(this, args);
      watchI18next(created);
      return created;
    };
  }
}

/** What a call of `t` translated: its key, namespace and locales, and how it resolved. */
function translation(i18n: I18n, args: readonly unknown[]): TranslationInput | undefined {
  const [keys] = args;
  const first = Array.isArray(keys) ? keys[0] : keys;
  if (typeof first !== 'string') return undefined;
  // t(key, options) or t(key, defaultValue, options).
  const options = [args[1], args[2]].find(
    (arg): arg is Record<string, unknown> => typeof arg === 'object' && arg !== null,
  );
  const locale = typeof options?.['lng'] === 'string' ? options['lng'] : i18n.language;
  const resolved = i18n.translator?.resolve?.(keys, options ?? {});
  const namespace =
    typeof resolved?.usedNS === 'string'
      ? resolved.usedNS
      : typeof options?.['ns'] === 'string'
        ? options['ns']
        : typeof i18n.options?.defaultNS === 'string'
          ? i18n.options.defaultNS
          : undefined;
  const key = typeof resolved?.usedKey === 'string' ? resolved.usedKey : first;
  const usedLocale = typeof resolved?.usedLng === 'string' ? resolved.usedLng : undefined;
  // A key found nowhere still resolves, to the last locale tried, without a text.
  const status =
    resolved?.res === undefined
      ? 'missing'
      : usedLocale !== undefined && locale !== undefined && usedLocale !== locale
        ? 'fallback'
        : 'found';
  return {
    key,
    ...(namespace === undefined ? {} : { namespace }),
    ...(locale === undefined ? {} : { locale }),
    ...(status === 'fallback' && usedLocale !== undefined ? { usedLocale } : {}),
    status,
  };
}
