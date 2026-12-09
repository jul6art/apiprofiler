// A classic script, loaded first in <head> and before the page's own scripts: it watches the
// fetch and XMLHttpRequest calls of the page from the start, and keeps those whose response
// carries a profile for the toolbar, a module that runs after the page's scripts. It has no
// import or export: a module would run too late.

/** A call of the page, as the toolbar lists it (its PageCall). */
interface WatchedCall {
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly token: string;
  readonly link: string | undefined;
  readonly durationMs: number;
}

/** What the toolbar reads: the calls so far, and a way to hear of the next ones. */
interface WatchedCalls {
  readonly calls: WatchedCall[];
  readonly listeners: ((call: WatchedCall) => void)[];
}

(() => {
  const page = window as unknown as { apiprofilerCalls?: WatchedCalls };
  if (page.apiprofilerCalls !== undefined) return;
  const state: WatchedCalls = { calls: [], listeners: [] };
  page.apiprofilerCalls = state;
  const TOKEN = /^[0-9a-z]{14}$/;
  const record = (call: WatchedCall): void => {
    state.calls.push(call);
    if (state.calls.length > 50) state.calls.shift();
    for (const listener of state.listeners) listener(call);
  };

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const started = performance.now();
    const response = await nativeFetch(input, init);
    try {
      const responseToken = response.headers.get('x-debug-token');
      if (responseToken !== null && TOKEN.test(responseToken)) {
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        const url = input instanceof Request ? input.url : String(input);
        record({
          method: method.toUpperCase(),
          url,
          status: response.status,
          token: responseToken,
          link: response.headers.get('x-debug-token-link') ?? undefined,
          durationMs: performance.now() - started,
        });
      }
    } catch {
      // The page's call matters more than the toolbar.
    }
    return response;
  };

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const requests = new WeakMap<XMLHttpRequest, { method: string; url: string; started: number }>();
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    requests.set(this, { method: method.toUpperCase(), url: String(url), started: 0 });
    return (open as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null,
  ) {
    const request = requests.get(this);
    if (request !== undefined) {
      request.started = performance.now();
      this.addEventListener('loadend', () => {
        try {
          const responseToken = this.getResponseHeader('x-debug-token');
          if (responseToken !== null && TOKEN.test(responseToken)) {
            record({
              method: request.method,
              url: request.url,
              status: this.status,
              token: responseToken,
              link: this.getResponseHeader('x-debug-token-link') ?? undefined,
              durationMs: performance.now() - request.started,
            });
          }
        } catch {
          // As for fetch.
        }
      });
    }
    return send.call(this, body);
  };
})();
