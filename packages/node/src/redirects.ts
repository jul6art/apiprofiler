import type { IncomingMessage } from 'node:http';

/** How long a redirect waits for the request that follows it. */
const TTL_MS = 10_000;
const MAX_ENTRIES = 200;

/**
 * The redirects the application answered in the last seconds, by client and target: the request
 * that follows one, from the same client to the same address, links to the redirect's profile.
 */
export class Redirects {
  readonly #recent = new Map<string, { readonly token: string; readonly at: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** The response to `url` (profile `token`) sent the client to `location`. */
  note(
    client: string,
    token: string,
    url: string,
    host: string | undefined,
    location: string,
  ): void {
    const target = targetOf(location, url, host);
    if (target === undefined) return;
    const key = `${client} ${target}`;
    this.#recent.delete(key);
    this.#recent.set(key, { token, at: this.#now() });
    if (this.#recent.size > MAX_ENTRIES) {
      const oldest = this.#recent.keys().next().value;
      if (oldest !== undefined) this.#recent.delete(oldest);
    }
  }

  /** The token of the redirect that sent this client to `url`, if any; each is used once. */
  take(client: string, url: string): string | undefined {
    const key = `${client} ${url}`;
    const entry = this.#recent.get(key);
    if (entry === undefined) return undefined;
    this.#recent.delete(key);
    return this.#now() - entry.at <= TTL_MS ? entry.token : undefined;
  }
}

/** A client: its address and its user agent, as a browser keeps them from one page to the next. */
export function clientOf(request: IncomingMessage): string {
  return `${request.socket.remoteAddress ?? ''} ${request.headers['user-agent'] ?? ''}`;
}

/** The path and query a `Location` sends to, on the same host; nothing for another host. */
function targetOf(location: string, url: string, host: string | undefined): string | undefined {
  try {
    const base = new URL(url, `http://${host ?? 'localhost'}`);
    const target = new URL(location, base);
    if (target.host !== base.host) return undefined;
    return `${target.pathname}${target.search}`;
  } catch {
    return undefined;
  }
}
