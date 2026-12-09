# Writing an adapter

An adapter adds to the profiles what only a framework knows: the route a request matched, its
handler and parameters, the application's route table, the errors its handlers throw, and the
profiler's UI served inside the application. Express, Fastify, NestJS and Hono have theirs
(`@apiprofiler/express` and the others). Any framework works without one: under
`apiprofiler dev`, every request of a `node:http` server gets a profile, with its SQL, outgoing
calls, logs and timeline.

An adapter needs only `@apiprofiler/node`. The two adapters below run in this repository's tests
(`packages/node/test/adapter-guide.test.ts`), on two small frameworks written there.

## The functions

| Function                                           | What it does                                                                                                                                                                                                                        |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startAdapter(framework, options)`                 | Starts the profiler, names the framework in every profile (with its installed version), and says the UI is mounted in the application. Returns the runtime, or `undefined` when the profiler is off: the adapter then does nothing. |
| `handleNodeRequest(runtime, request, response)`    | Answers a `node:http` request to the profiler's path (`/_profiler`): the UI, its API and the MCP server. Resolves to `true` when it did.                                                                                            |
| `handleProfilerRequest(runtime, request)`          | The same for a Fetch `Request`: a `Response`, or `undefined` for any other path.                                                                                                                                                    |
| `ensureRequestProfile(runtime, request, response)` | Opens the profile of a `node:http` request, if Node's HTTP diagnostics channel did not (Bun, a test's `inject()`).                                                                                                                  |
| `openFetchProfile(runtime, request)`               | Opens the profile of a Fetch `Request`: `run(callback)` runs the handler with the profile current, `finish(response)` adds the token headers and closes it.                                                                         |
| `profileOfRequest(request)`                        | The profile of a `node:http` request.                                                                                                                                                                                               |
| `profile.setRoute(route, handler, params)`         | The route the request matched, the handler's name, the parameters: the routing panel and the profile list.                                                                                                                          |
| `runtime.routes = () => [...]`                     | The application's route table, `{ method, path, handler }` each, read when a profile closes.                                                                                                                                        |
| `recordHandlerError(runtime, profile, error)`      | An error a handler threw, in the exception panel.                                                                                                                                                                                   |
| `lifecycleStep(name)`                              | A step of the framework (a hook, a guard) in the timeline: returns the function that ends it, `end(failed)`.                                                                                                                        |
| `profileOf(response, { storage })`                 | In a test, the profile of a response: re-export it from the adapter.                                                                                                                                                                |

## A framework on `node:http`

Its server is Node's: the profile opens on its own, on Node's request start channel. The adapter
serves the UI, then adds what the framework knows, from three of its hooks: before each request,
once a route matched, and when a handler throws.

```ts
import type { ProfilerOptions } from '@apiprofiler/node';
import {
  ensureRequestProfile,
  handleNodeRequest,
  profileOfRequest,
  recordHandlerError,
  startAdapter,
} from '@apiprofiler/node';

export function profileTiny(app: TinyApp, options: ProfilerOptions = {}): void {
  const runtime = startAdapter('tiny', options);
  if (runtime === undefined) return;
  runtime.routes = () =>
    app.routes.map((route) => ({
      method: route.method,
      path: route.path,
      handler: route.handler.name || 'anonymous',
    }));
  app.hooks.onRequest = async (request, response) => {
    if (await handleNodeRequest(runtime, request, response)) return true;
    ensureRequestProfile(runtime, request, response);
    return false;
  };
  app.hooks.onRoute = (request, route, params) => {
    profileOfRequest(request)?.setRoute(route.path, route.handler.name || 'anonymous', params);
  };
  app.hooks.onError = (request, error) => {
    recordHandlerError(runtime, profileOfRequest(request), error);
  };
}
```

## A framework of Fetch handlers

A `Request` in, a `Response` out (Hono, and the frameworks of Bun and Deno): the adapter opens the
profile itself, runs the handler in it, and closes it with the response.

```ts
import type { ProfilerOptions } from '@apiprofiler/node';
import {
  handleProfilerRequest,
  openFetchProfile,
  recordHandlerError,
  startAdapter,
} from '@apiprofiler/node';

type FetchHandler = (request: Request) => Promise<Response>;

export function profileFetch(handler: FetchHandler, options: ProfilerOptions = {}): FetchHandler {
  const runtime = startAdapter('fetchy', options);
  if (runtime === undefined) return handler;
  return async (request) => {
    const answer = await handleProfilerRequest(runtime, request);
    if (answer !== undefined) return answer;
    const opened = openFetchProfile(runtime, request);
    if (opened === undefined) return handler(request);
    let response: Response | undefined;
    try {
      response = await opened.run(() => handler(request));
      return response;
    } catch (error) {
      recordHandlerError(runtime, opened.profile, error);
      throw error;
    } finally {
      opened.finish(response);
    }
  };
}
```

## Testing it

`profileOf(response, { storage })` waits for the profile of a response; a `MemoryStorage` in the
options keeps the test's profiles out of `.apiprofiler/`. The test of the two adapters above asserts
the route, the handler, the parameters, the route table, a lifecycle step, a handler's error and
the UI.

Rules every adapter keeps: never break the application (an error of the profiler is reported, the
request goes on), never profile the profiler's own path, and read the framework's request rather
than parse the URL again where the framework already did.
