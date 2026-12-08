import { getRuntime } from './runtime.ts';

type Callback = (error: unknown, html?: unknown) => void;
type Render = (this: unknown, name: unknown, options?: unknown, callback?: unknown) => unknown;

const watchedResponses = new WeakSet<object>();
const watchedApps = new WeakSet<object>();

/** Options Express adds to the data of a template: not the application's. */
const EXPRESS_KEYS = new Set(['_locals', 'cache', 'settings']);

/**
 * Records the templates an Express application renders (NestJS on Express too). `res.render` is
 * Express's, on the response prototype every application shares: it is wrapped once, and wraps in
 * turn the `app.render` of the application that renders, a sub-application included, which times
 * the rendering and calls back as Express expects. The wrappers read the running profiler when they
 * are called: they outlive a profiler that stops.
 */
export function watchExpressViews(response: object): void {
  let owner: object | null = response;
  while (owner !== null && !Object.hasOwn(owner, 'render')) owner = Object.getPrototypeOf(owner);
  if (owner === null || owner === response || watchedResponses.has(owner)) return;
  const render = (owner as { render?: unknown }).render;
  if (typeof render !== 'function') return;
  watchedResponses.add(owner);
  (owner as { render: unknown }).render = function render$(
    this: { req?: { app?: unknown } },
    ...args: unknown[]
  ): unknown {
    const app = this.req?.app;
    if (typeof app === 'function' || (typeof app === 'object' && app !== null)) {
      try {
        watchApp(app);
      } catch (error) {
        getRuntime()?.reportError(error);
      }
    }
    return render.apply(this, args);
  };
}

function watchApp(app: object): void {
  if (watchedApps.has(app)) return;
  const render = (app as { render?: unknown }).render;
  if (typeof render !== 'function') return;
  watchedApps.add(app);
  (app as { render: Render }).render = function render$(name, options, callback) {
    const done = (typeof options === 'function' ? options : callback) as Callback | undefined;
    const data = typeof options === 'function' ? undefined : options;
    const runtime = getRuntime();
    const profile = runtime?.currentProfile();
    if (
      runtime === undefined ||
      profile === undefined ||
      typeof done !== 'function' ||
      typeof name !== 'string'
    )
      return (render as Render).call(this, name, options, callback);
    const started = runtime.recorder.now();
    const keys = templateKeys(data);
    return (render as Render).call(this, name, data ?? {}, (error: unknown, html?: unknown) => {
      try {
        profile.addRender({
          template: name,
          startTime: started,
          durationMs: runtime.recorder.now() - started,
          keys,
          ...(error === null || error === undefined
            ? {}
            : { error: error instanceof Error ? error.message : String(error) }),
        });
      } catch (failure) {
        runtime.reportError(failure);
      }
      done(error, html);
    });
  };
}

/** Names of the data given to the template: the options, and `res.locals`. */
function templateKeys(data: unknown): string[] {
  if (typeof data !== 'object' || data === null) return [];
  const locals = (data as { _locals?: unknown })._locals;
  const keys = new Set([
    ...(typeof locals === 'object' && locals !== null ? Object.keys(locals) : []),
    ...Object.keys(data),
  ]);
  return [...keys].filter((key) => !EXPRESS_KEYS.has(key));
}
