# Security Policy

## Supported versions

No usable version of apiprofiler has been released yet: the `0.0.1` packages on npm
(`@apiprofiler/cli`, `@apiprofiler/create`) only reserve the names. Once the first release ships,
security fixes go to the latest release only.

| Version                   | Supported |
| ------------------------- | --------- |
| latest `0.x` release      | ✅        |
| any older release or fork | ❌        |

Upgrade to the latest release before reporting, in case the problem is already gone.

## What is in scope

apiprofiler records everything a request touches (headers, bodies, SQL, logs, environment) and serves
it back through a web UI, a toolbar and an MCP server. It is a development tool, and its guarantees are
what keep that data on the developer's machine. What matters most:

- **Running where it should not** — the profiler active when `NODE_ENV` is `production` without
  `APIPROFILER_ENABLED=1` and an access token, or starting in production without that token.
- **Reachable from outside** — the UI or the MCP server answering a request whose `Host` or `Origin`
  header is neither local nor in `allowedHosts` (DNS rebinding included), or the generic mode's port
  bound to anything but `127.0.0.1`.
- **Secrets reaching the disk, the UI or the MCP server** — a masking rule bypassed: the
  `authorization`, `cookie`, `set-cookie`, `x-api-key` or `proxy-authorization` headers, a key
  containing `password`, `token`, `secret` or `apikey` at any depth, the value of an environment
  variable.
- **Path traversal** — a token, a panel name or any other value from a URL or an MCP call reaching the
  file system without being validated.
- **Captured data turned into code or instructions** — a captured body, header or log rendered unescaped
  in the UI or the toolbar, or returned by the MCP server mixed with the tool's own messages instead of
  in a separate data field.
- **The actions** — `explain_query` or `replay_request` usable without being enabled, an `EXPLAIN` that
  can write, or a replay that forwards cookies or the authorization header.
- **Data leaving the machine** — any network call made by the profiler itself: telemetry, a CDN, an
  update check.

Out of scope: vulnerabilities in OpenTelemetry, in a framework or in any other third-party package —
report those to the project that owns the code. Also out of scope: an application that enables the
profiler in production on purpose and exposes it, though documentation that makes this easy to do by
mistake is worth an issue of its own.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

Use [GitHub's private vulnerability reporting](https://github.com/jul6art/apiprofiler/security/advisories/new)
(the **Security** tab → _Report a vulnerability_). It opens a draft advisory only you and the
maintainers can read, and it is the channel this project prefers — no email address needs to be
published for it to work.

Please include:

- the apiprofiler packages and versions you are running (`npm ls "@apiprofiler/*"`),
- the Node.js version, the framework and its version,
- your `apiprofiler.config.ts`, if you have one,
- the shortest reproduction you have — ideally a failing test against this repository, since that is
  what a fix will be built on,
- what an attacker gains: which data is read, from where, and what they need to reach it.

## What to expect

- An acknowledgement within **7 days**.
- An assessment — accepted, out of scope, or needing more detail — within **14 days**.
- For an accepted report: a fix released on the latest version, a
  [security advisory](https://github.com/jul6art/apiprofiler/security/advisories) describing the impact
  and the version to upgrade to, and credit in it unless you ask otherwise.

Please give the maintainers a reasonable window to ship a release before disclosing publicly. This
project runs no bug-bounty programme and offers no payment.
