import type { ActiveProfile } from '@apiprofiler/core';
import type { Runtime } from '@apiprofiler/node';
import type { Context } from 'hono';

/**
 * Times `c.render`, which renders a JSX component or a string through the renderer a middleware
 * such as `jsxRenderer` set: the view is the component, its data the names of its props and of
 * the props given to the layout. `render` is a getter of Hono's context: the context gets its own.
 */
export function watchRender(runtime: Runtime, context: Context, profile: ActiveProfile): void {
  try {
    const render = context.render as (...args: unknown[]) => unknown;
    const watched = (...args: unknown[]): unknown => {
      const started = runtime.recorder.now();
      const [content, layoutProps] = args;
      const record = (error?: unknown): void => {
        try {
          profile.addRender({
            template: viewName(content),
            startTime: started,
            durationMs: runtime.recorder.now() - started,
            keys: [...new Set([...propNames(content), ...dataKeys(layoutProps)])],
            ...(error === undefined
              ? {}
              : { error: error instanceof Error ? error.message : String(error) }),
          });
        } catch (failure) {
          runtime.reportError(failure);
        }
      };
      let result: unknown;
      try {
        result = render(...args);
      } catch (error) {
        record(error);
        throw error;
      }
      if (!(result instanceof Promise)) {
        record();
        return result;
      }
      return result.then(
        (value: unknown) => {
          record();
          return value;
        },
        (error: unknown) => {
          record(error);
          throw error;
        },
      );
    };
    Object.defineProperty(context, 'render', {
      value: watched,
      configurable: true,
      writable: true,
    });
  } catch (error) {
    runtime.reportError(error);
  }
}

/** The component of a JSX element (`Page`), a tag (`<h1>`), or a string rendered as it is. */
function viewName(content: unknown): string {
  const tag = (content as { tag?: unknown } | null)?.tag;
  if (typeof tag === 'function') return tag.name === '' ? 'anonymous component' : tag.name;
  if (typeof tag === 'string') return `<${tag}>`;
  return typeof content === 'string' ? 'string' : typeof content;
}

function propNames(content: unknown): string[] {
  const props = (content as { tag?: unknown; props?: unknown } | null)?.props;
  return dataKeys(props).filter((key) => key !== 'children');
}

function dataKeys(data: unknown): string[] {
  return typeof data === 'object' && data !== null ? Object.keys(data).slice(0, 100) : [];
}
