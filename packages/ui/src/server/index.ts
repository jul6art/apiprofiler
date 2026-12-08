import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AlertCode,
  MailsCollector,
  Profile,
  ProfileQuery,
  ProfileStorage,
  ProfileType,
} from '@apiprofiler/core';
import {
  ALERT_CODES,
  compareProfiles,
  isProfileToken,
  MAX_LIST_LIMIT,
  PROFILE_TYPES,
  tokenTime,
} from '@apiprofiler/core';

/** What the UI needs from the server that mounts it. */
export interface UiContext {
  readonly storage: ProfileStorage;
  /** Path of the profiler, `/_profiler` by default. */
  readonly basePath: string;
  /** Path below `basePath`, starting with `/`. */
  readonly subPath: string;
  /** Editor of the links to source files: `vscode`, `cursor`, `webstorm`… or a template. */
  readonly ide: string;
  /** The action tools the application turned on: with an explainer, queries can be explained. */
  readonly mcpActions?: { readonly explain?: unknown; readonly replay?: boolean };
}

/** A request is being written for this long after its token was created, at most. */
const WRITE_DELAY_MS = 10_000;

const PACKAGE_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
/** Folders of the UI's files: the compiled client and the stylesheets and pictures. */
export const UI_FILES: { readonly client: string; readonly assets: string } = {
  client: join(PACKAGE_ROOT, 'dist', 'client'),
  assets: join(PACKAGE_ROOT, 'assets'),
};

const STATIC_ROOTS: Readonly<Record<string, string>> = {
  'assets/client/': join(PACKAGE_ROOT, 'dist', 'client'),
  'assets/': join(PACKAGE_ROOT, 'assets'),
};
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/**
 * The HTML of an e-mail, in the frame of the mails panel: its own inline styles and inline
 * pictures, no script, nothing fetched from elsewhere (no tracking pixel), a sandbox of its own.
 */
const MAIL_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'content-type': 'text/html; charset=utf-8',
};

/**
 * The UI's routes: the pages (list, profile, latest), their static files, and the JSON API the
 * pages read. Returns nothing for any other path, so that other handlers can answer it.
 */
export async function handleUiRequest(
  request: Request,
  context: UiContext,
): Promise<Response | undefined> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return undefined;
  const { subPath, basePath, storage } = context;
  const url = new URL(request.url);

  if (subPath === '/' || subPath === '' || subPath === '/compare') return page(context);
  if (subPath === '/latest') {
    const [latest] = await storage.list({ limit: 1 });
    return redirect(latest === undefined ? `${basePath}/` : `${basePath}/${latest.token}`);
  }
  if (subPath.startsWith('/assets/')) return asset(subPath.slice(1));
  if (subPath === '/api/profiles') {
    const query = listQuery(url.searchParams);
    const text = url.searchParams.get('q')?.trim().toLowerCase();
    if (text === undefined || text === '') return json(await storage.list(query));
    // The search field matches a part of the URL or the start of a token.
    const matches = (await storage.list({ ...query, limit: MAX_LIST_LIMIT })).filter(
      (header) =>
        header.token.startsWith(text) || (header.summary.url ?? '').toLowerCase().includes(text),
    );
    return json(matches.slice(0, query.limit ?? 50));
  }

  const api = /^\/api\/profiles\/([0-9a-z]{14})(\/children|\/summary)?$/.exec(subPath);
  if (api !== null) {
    const token = api[1] as string;
    if (api[2] === '/children') return json(await storage.list({ parentToken: token, limit: 100 }));
    const profile =
      api[2] === '/summary' ? await storage.readHeader(token) : await storage.read(token);
    if (profile !== undefined) return json(profile);
    const pending = Date.now() - tokenTime(token) < WRITE_DELAY_MS;
    return json(
      { error: pending ? 'This profile is being written.' : 'Profile not found.', pending },
      404,
    );
  }

  if (subPath === '/api/compare') {
    const tokens = [url.searchParams.get('base') ?? '', url.searchParams.get('head') ?? ''];
    if (!tokens.every(isProfileToken))
      return json({ error: 'Give the tokens of two profiles: base and head.' }, 400);
    const [base, head] = await Promise.all(tokens.map((token) => storage.read(token)));
    if (base === undefined || head === undefined)
      return json(
        { error: `Profile not found: ${base === undefined ? tokens[0] : tokens[1]}.` },
        404,
      );
    return json({ base: headerOf(base), head: headerOf(head), ...compareProfiles(base, head) });
  }

  // A profile as a file, to attach to a bug report: what was written, masked already.
  const exported = /^\/api\/profiles\/([0-9a-z]{14})\/export$/.exec(subPath);
  if (exported !== null) {
    const profile = await storage.read(exported[1] as string);
    if (profile === undefined) return notFound();
    return new Response(`${JSON.stringify(profile, null, 2)}\n`, {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="apiprofiler-${profile.token}.json"`,
        'x-content-type-options': 'nosniff',
      },
    });
  }

  const mail = /^\/api\/profiles\/([0-9a-z]{14})\/mails\/(\d{1,4})$/.exec(subPath);
  if (mail !== null) {
    const profile = await storage.read(mail[1] as string);
    const mails = profile?.collectors['mails'] as MailsCollector | undefined;
    const html = mails?.mails[Number(mail[2])]?.html;
    return html === undefined ? notFound() : new Response(html, { headers: MAIL_HEADERS });
  }

  const token = subPath.slice(1);
  if (isProfileToken(token)) return page(context);
  return undefined;
}

/** The actions the application turned on, for the buttons of the page. */
function actionsMeta(context: UiContext): string {
  const actions = [
    context.mcpActions?.explain === undefined ? '' : 'explain',
    context.mcpActions?.replay === true ? 'replay' : '',
  ].filter((action) => action !== '');
  return actions.length === 0
    ? ''
    : `\n<meta name="apiprofiler-actions" content="${actions.join(' ')}">`;
}

/** The header of a profile, as the list gives it. */
function headerOf(profile: Profile): Record<string, unknown> {
  const { token, type, startedAt, durationMs, parentToken, summary, app } = profile;
  return { token, type, startedAt, durationMs, parentToken, summary, app };
}

/** Reads the filters of the list from a query string. */
export function listQuery(params: URLSearchParams): ProfileQuery {
  const number = (name: string): number | undefined => {
    const value = params.get(name);
    if (value === null || value === '') return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const text = (name: string): string | undefined => {
    const value = params.get(name)?.trim();
    return value === undefined || value === '' ? undefined : value;
  };
  const type = text('type');
  const alert = text('alert');
  const before = text('before');
  const status = text('status');
  const statusClass =
    status !== undefined && /^[1-5]xx$/.test(status) ? Number(status[0]) * 100 : undefined;
  const query: Record<string, unknown> = {
    type:
      type !== undefined && (PROFILE_TYPES as readonly string[]).includes(type)
        ? (type as ProfileType)
        : undefined,
    method: text('method'),
    urlContains: text('url'),
    status: statusClass === undefined ? number('status') : undefined,
    minStatus: statusClass,
    maxStatus: statusClass === undefined ? undefined : statusClass + 99,
    minDurationMs: number('minDurationMs'),
    hasAlert:
      alert === undefined
        ? undefined
        : alert === 'any'
          ? true
          : (ALERT_CODES as readonly string[]).includes(alert)
            ? (alert as AlertCode)
            : undefined,
    ip: text('ip'),
    since: number('since'),
    before: before !== undefined && isProfileToken(before) ? before : undefined,
    limit: number('limit'),
  };
  return Object.fromEntries(
    Object.entries(query).filter(([, value]) => value !== undefined),
  ) as ProfileQuery;
}

function page(context: UiContext): Response {
  const base = escapeAttribute(context.basePath);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="apiprofiler-base" content="${base}">
<meta name="apiprofiler-ide" content="${escapeAttribute(context.ide)}">${actionsMeta(context)}
<title>apiprofiler</title>
<link rel="icon" href="${base}/assets/logo.svg" type="image/svg+xml">
<link rel="stylesheet" href="${base}/assets/app.css">
<script type="module" src="${base}/assets/client/main.js"></script>
</head>
<body>
<noscript>The profiler needs JavaScript.</noscript>
</body>
</html>
`;
  return new Response(html, {
    headers: { ...SECURITY_HEADERS, 'content-type': 'text/html; charset=utf-8' },
  });
}

async function asset(path: string): Promise<Response | undefined> {
  for (const [prefix, root] of Object.entries(STATIC_ROOTS)) {
    if (!path.startsWith(prefix)) continue;
    const file = normalize(join(root, path.slice(prefix.length)));
    const type = CONTENT_TYPES[extname(file)];
    // Only known file types, and never outside the folder.
    if (type === undefined || !file.startsWith(root + sep)) return notFound();
    try {
      return new Response(await readFile(file), {
        headers: { ...SECURITY_HEADERS, 'content-type': type },
      });
    } catch {
      return notFound();
    }
  }
  return notFound();
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8' },
  });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { ...SECURITY_HEADERS, location } });
}

function notFound(): Response {
  return json({ error: 'Not found' }, 404);
}

function escapeAttribute(value: string): string {
  return value.replace(/[&"<>]/g, (character) => `&#${character.charCodeAt(0)};`);
}
