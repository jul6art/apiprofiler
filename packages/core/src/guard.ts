/** Host names that the UI and the MCP server accept by default. */
export const DEFAULT_ALLOWED_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '::1'];

/**
 * Tells whether a request to the UI or the MCP server may be answered: its `Host` and, when
 * present, its `Origin` must name an allowed host. This is the defence against DNS rebinding:
 * a page of another site that resolves its name to 127.0.0.1 still sends its own host name.
 */
export function isAllowedRequest(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  allowedHosts: readonly string[] = DEFAULT_ALLOWED_HOSTS,
): boolean {
  const allowed = new Set(allowedHosts.map((host) => normalizeHost(host)));
  const host = single(headers['host']);
  if (host === undefined || !allowed.has(hostName(host))) return false;

  const origin = single(headers['origin']);
  if (origin === undefined || origin === 'null') return origin === undefined;
  try {
    return allowed.has(normalizeHost(new URL(origin).hostname));
  } catch {
    return false;
  }
}

/** The host name of a `Host` header, without its port. */
export function hostName(host: string): string {
  const trimmed = host.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end === -1 ? trimmed : trimmed.slice(1, end);
  }
  const colon = trimmed.indexOf(':');
  return colon === -1 ? trimmed : trimmed.slice(0, colon);
}

function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

function single(value: string | readonly string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : value?.[0];
}
