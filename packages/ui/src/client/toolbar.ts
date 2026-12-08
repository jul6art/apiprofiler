import type { ProfileHeader } from '@apiprofiler/core';
import type { Child } from './dom.ts';
import { h, logo, replaceChildren } from './dom.ts';
import { duration, statusClass } from './format.ts';
import { icon } from './icons.ts';

/**
 * The toolbar of a page rendered by the application: a bar at the bottom of the page with the
 * figures of its profile, each a link to its panel, and the fetch and XHR calls the page makes,
 * each with the link to its own profile. It lives in a shadow root: the page's styles do not
 * reach it, and its styles do not reach the page.
 */
interface PageCall {
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly token: string;
  /** The X-Debug-Token-Link header: the profile on the server that answered. */
  readonly link: string | undefined;
  readonly durationMs: number;
}

const STORAGE_KEY = 'apiprofiler-toolbar';
const script = document.querySelector<HTMLScriptElement>('script[data-apiprofiler-base]');
const token = script?.dataset['apiprofilerToken'];
const base = script?.dataset['apiprofilerBase'] ?? '/_profiler';

// A page the application rendered has its token; a page of a separate frontend (the Vite
// plugin) has none, and the toolbar lists the calls to the API only.
if (script !== null && document.getElementById('apiprofiler-toolbar') === null) {
  mount(token !== undefined && /^[0-9a-z]{14}$/.test(token) ? token : undefined);
}

function mount(pageToken: string | undefined): void {
  const host = h('div', { id: 'apiprofiler-toolbar' });
  const root = host.attachShadow({ mode: 'open' });
  const bar = h('div', { class: 'bar', role: 'region', 'aria-label': 'apiprofiler toolbar' });
  const calls: PageCall[] = [];
  const callsBlock = h('button', {
    type: 'button',
    class: 'block calls',
    hidden: true,
    'aria-expanded': 'false',
  });
  const callsList = h('div', { class: 'calls-list', hidden: true });
  const minimized = localStorage.getItem(STORAGE_KEY) === 'min';
  const toggle = h(
    'button',
    {
      type: 'button',
      class: 'toggle',
      'aria-label': minimized ? 'Show the profiler toolbar' : 'Hide the profiler toolbar',
    },
    logo(20),
  );
  root.append(
    h('link', { rel: 'stylesheet', href: `${base}/assets/toolbar.css` }),
    h('div', { class: `toolbar ${minimized ? 'is-min' : ''}` }, toggle, bar, callsList),
  );
  document.body.appendChild(host);

  toggle.addEventListener('click', () => {
    const container = root.querySelector('.toolbar');
    const min = container?.classList.toggle('is-min') ?? false;
    toggle.setAttribute(
      'aria-label',
      min ? 'Show the profiler toolbar' : 'Hide the profiler toolbar',
    );
    localStorage.setItem(STORAGE_KEY, min ? 'min' : 'open');
  });
  callsBlock.addEventListener('click', () => {
    const open = callsList.hidden;
    callsList.hidden = !open;
    callsBlock.setAttribute('aria-expanded', String(open));
  });

  const drawCalls = (): void => {
    callsBlock.hidden = calls.length === 0;
    replaceChildren(
      callsBlock,
      icon('http', 14),
      h('b', {}, String(calls.length)),
      calls.length === 1 ? ' call' : ' calls',
    );
    replaceChildren(
      callsList,
      h('p', { class: 'calls-title' }, 'Requests of this page'),
      h(
        'ol',
        {},
        calls.map((call) =>
          h(
            'li',
            {},
            h('span', { class: statusClass(call.status) }, String(call.status)),
            h('span', { class: 'method' }, call.method),
            h('span', { class: 'url', title: call.url }, call.url),
            h('span', { class: 'time' }, duration(call.durationMs)),
            h('a', { href: profileHref(call), target: '_blank', rel: 'noopener' }, call.token),
          ),
        ),
      ),
    );
  };
  watchCalls((call) => {
    calls.push(call);
    if (calls.length > 50) calls.shift();
    drawCalls();
  });

  if (pageToken === undefined) {
    replaceChildren(
      bar,
      h('span', { class: 'block muted' }, 'apiprofiler · calls of this page'),
      callsBlock,
    );
    callsBlock.hidden = false;
    replaceChildren(callsBlock, icon('http', 14), h('b', {}, '0'), ' calls');
    return;
  }
  void load(pageToken).then((header) => {
    replaceChildren(
      bar,
      header === undefined ? h('span', { class: 'block' }, 'Profile not found') : blocks(header),
      callsBlock,
    );
  });
  replaceChildren(bar, h('span', { class: 'block muted' }, 'Profiling…'), callsBlock);
}

/**
 * The page of a call's profile: the link its server gave, when it is a web link, else the
 * profiler of this page's server.
 */
function profileHref(call: PageCall): string {
  if (call.link !== undefined && /^https?:\/\//.test(call.link)) return call.link;
  return `${base}/${call.token}`;
}

async function load(pageToken: string): Promise<ProfileHeader | undefined> {
  // The profile is written once the page is sent: it may take a moment to appear.
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await fetch(`${base}/api/profiles/${pageToken}/summary`, {
      headers: { accept: 'application/json' },
    }).catch(() => undefined);
    if (response?.ok === true) return (await response.json()) as ProfileHeader;
    const body = (await response?.json().catch(() => ({}))) as { pending?: boolean } | undefined;
    if (body?.pending !== true) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return undefined;
}

function blocks(header: ProfileHeader): Child {
  const { summary } = header;
  const { counts } = summary;
  const link = (panel: string, tone: string, ...content: Child[]): HTMLElement =>
    h(
      'a',
      {
        class: `block ${tone}`,
        href: `${base}/${header.token}#${panel}`,
        target: '_blank',
        rel: 'noopener',
      },
      content,
    );
  const alerts = new Set(summary.alerts);
  const status = summary.status ?? 0;
  return [
    summary.redirectedFrom === undefined
      ? null
      : h(
          'a',
          {
            class: 'block',
            href: `${base}/${summary.redirectedFrom}`,
            title: 'The profile of the redirect that led here',
            target: '_blank',
            rel: 'noopener',
          },
          icon('redirect', 14),
          'redirect',
        ),
    link(
      'request',
      `status ${status >= 500 ? 'tone-error' : status >= 400 ? 'tone-warn' : 'tone-ok'}`,
      h('b', {}, String(summary.status ?? '')),
      summary.handler === undefined ? null : ` @ ${summary.handler}`,
    ),
    link(
      'performance',
      alerts.has('event-loop-blocked') ? 'tone-warn' : '',
      icon('clock', 14),
      h('b', {}, duration(header.durationMs)),
    ),
    link(
      'db',
      alerts.has('n+1') || alerts.has('slow-query') || alerts.has('duplicate-query')
        ? 'tone-warn'
        : '',
      icon('db', 14),
      h('b', {}, String(counts.queries)),
      counts.queries === 0 ? ' queries' : ` in ${duration(counts.queryTimeMs)}`,
      alerts.has('n+1') ? ' · N+1' : null,
    ),
    counts.logErrors + counts.logWarnings === 0
      ? null
      : link(
          'logs',
          counts.logErrors > 0 ? 'tone-error' : 'tone-warn',
          icon('logs', 14),
          h('b', {}, String(counts.logErrors + counts.logWarnings)),
          counts.logErrors > 0 ? ' errors' : ' warnings',
        ),
    counts.exceptions === 0
      ? null
      : link(
          'exception',
          'tone-error',
          icon('exception', 14),
          h('b', {}, String(counts.exceptions)),
        ),
    counts.httpCalls === 0
      ? null
      : link(
          'http-client',
          alerts.has('http-loop') || alerts.has('duplicate-http-call') ? 'tone-warn' : '',
          icon('http', 14),
          h('b', {}, String(counts.httpCalls)),
          ' outgoing',
        ),
    counts.cacheCalls > 0
      ? link(
          'cache',
          alerts.has('cache-loop') ? 'tone-warn' : '',
          icon('cache', 14),
          h('b', {}, String(counts.cacheCalls)),
          ' cache',
        )
      : null,
    counts.messages > 0
      ? link('messages', '', icon('messages', 14), h('b', {}, String(counts.messages)), ' sent')
      : null,
    counts.mails > 0
      ? link('mails', '', icon('mail', 14), h('b', {}, String(counts.mails)), ' e-mails')
      : null,
    (counts.missingTranslations ?? 0) > 0
      ? link(
          'translation',
          'tone-warn',
          icon('translation', 14),
          h('b', {}, String(counts.missingTranslations)),
          ' missing translations',
        )
      : null,
    (counts.realtime ?? 0) > 0
      ? link('realtime', '', icon('realtime', 14), h('b', {}, String(counts.realtime)), ' realtime')
      : null,
    (counts.notifications ?? 0) > 0
      ? link(
          'notifier',
          '',
          icon('bell', 14),
          h('b', {}, String(counts.notifications)),
          ' notifications',
        )
      : null,
    (counts.llmCalls ?? 0) > 0
      ? link(
          'llm',
          '',
          icon('llm', 14),
          h('b', {}, String(counts.llmCalls)),
          ` LLM, ${(counts.llmTokens ?? 0).toLocaleString('en')} tokens`,
        )
      : null,
    Object.entries(summary.custom ?? {}).map(([name, custom]) =>
      custom.count === undefined && custom.label === undefined
        ? null
        : link(
            `custom-${name}`,
            '',
            icon('custom', 14),
            custom.count === undefined ? null : h('b', {}, String(custom.count)),
            ` ${custom.label ?? name}`,
          ),
    ),
    summary.user === undefined
      ? null
      : link('security', '', icon('user', 14), h('b', {}, summary.user)),
    header.app.framework === undefined
      ? null
      : h(
          'span',
          { class: 'block muted' },
          `${header.app.framework.name} ${header.app.framework.version}`,
        ),
  ];
}

/** Calls the page makes with fetch and XMLHttpRequest, when their response carries a profile. */
function watchCalls(record: (call: PageCall) => void): void {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const started = performance.now();
    const response = await nativeFetch(input, init);
    try {
      const responseToken = response.headers.get('x-debug-token');
      if (responseToken !== null && /^[0-9a-z]{14}$/.test(responseToken)) {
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
        const responseToken = this.getResponseHeader('x-debug-token');
        if (responseToken !== null && /^[0-9a-z]{14}$/.test(responseToken)) {
          record({
            method: request.method,
            url: request.url,
            status: this.status,
            token: responseToken,
            link: this.getResponseHeader('x-debug-token-link') ?? undefined,
            durationMs: performance.now() - request.started,
          });
        }
      });
    }
    return send.call(this, body);
  };
}
