# Contributing to apiprofiler

apiprofiler is a per-request profiler for JavaScript backends, in the spirit of the Symfony
WebProfiler: every request, command or job produces one profile, read by developers in a toolbar and a
web UI, and by coding agents through an MCP server. It is a monorepo of npm packages published under the
`@apiprofiler` scope.

The project is young: the first release is not out, and the order in which the pieces are built is set
(the profile model and storage first, then the OpenTelemetry bridge, the framework adapters, the UI, the
MCP server, the CLI). A pull request that fits that order is easier to take than one that jumps ahead —
when in doubt, open an issue first.

Read [README.md](../README.md) first; it says what the project is and what it is not. This file covers
the workflow.

## Before you open anything

- **Bug** → open an [issue](https://github.com/jul6art/apiprofiler/issues/new/choose) with the package
  versions, the Node.js version, the framework and the shortest reproduction you can write. A failing
  test is worth more than a description, and it is what a fix will be built on.
- **New feature, new panel, new framework, new configuration option** → open an issue first. Every
  option and every panel is something the project then maintains across framework and library
  versions; that is cheaper to discuss before the code than after.
- **Security problem** → do not open an issue. Follow [SECURITY.md](SECURITY.md).

## Setting up

```bash
git clone https://github.com/jul6art/apiprofiler.git
cd apiprofiler
npm ci
```

You need Node.js **22.15 or later** and npm 10 or later. There is nothing else to install: the packages
are npm workspaces under `packages/`, built together by TypeScript project references.

## The quality gate

```bash
npm run check
```

That is the whole contract, and it runs the three checks in the order the CI runs them:

| Step         | What it is                                                | Fix it with      |
| ------------ | --------------------------------------------------------- | ---------------- |
| `biome ci .` | Biome: lint and format, for code, JSON, YAML and Markdown | `npm run format` |
| `tsc -b`     | TypeScript 7 in strict mode, sources and tests            | by hand          |
| `vitest run` | the tests of every package                                | by hand          |

`npm run check` green is the minimum for a pull request, not the goal. Read the test count it prints:
a green run with fewer tests than you expected is not a green run.

## What the CI checks that your machine does not

[`.github/workflows/ci.yml`](workflows/ci.yml) runs the same gate on **Node.js 22.15.0, 24 and 26**,
from a clean `npm ci`. 22.15.0 is the floor, set by `@fastify/otel`: an API added in a later Node.js
release passes on your machine and fails there. `@types/node` stays on the 22 line for the same reason,
so the type checker catches most of these first.

## Semantic versioning

The packages are installed by applications through npm, so the version number is part of the interface.
Before 1.0, a minor version may break; the release notes say how. From 1.0:

- **patch** — a fix that changes no exported signature, no option and no default;
- **minor** — something added that existing code and configuration keep working without;
- **major** — anything an application must change: a removed or renamed option, a changed default, a
  narrowed type, a raised Node.js floor, a dropped framework version.

The profile's JSON schema is versioned on its own (`schemaVersion`): a change that an older UI or MCP
server cannot read is a new schema version, whatever the package version says.

## House rules

1. **Never break the application.** Every error inside the profiler is caught and logged; nothing the
   profiler does may change a response, delay it on the request path or crash the process. Under load,
   the profile reports the problem instead of collection being suspended.

2. **Development only, local by default.** Nothing leaves the machine: no telemetry, no CDN, no update
   check. The UI and the MCP server answer 403 to a non-local `Host` or `Origin`, and the profiler refuses
   to start in production without explicit configuration.

3. **Mask before writing.** Secrets are masked when the profile is written, so neither the disk, nor the
   UI, nor the MCP server ever sees the original value. A new collector applies the masking rules to
   everything it records.

4. **Nothing to instrument by hand.** Collection goes through OpenTelemetry instrumentations and Node.js
   diagnostics channels. Prefer an instrumentation maintained upstream to code of our own, and say in the
   pull request why there is none when you write one.

5. **One profile per local root span.** A profile opens on a SERVER or CONSUMER span, or on a span whose
   parent is outside the process — never per trace id. Child profiles point to their parent through
   `parentToken`.

6. **Tokens name files.** Any value that reaches the storage from a URL or from the MCP server goes
   through `isProfileToken()` first.

7. **The MCP server is deterministic.** Same profile, same output: stable order, bounded size,
   pagination when truncated, and no text written by a model. Captured data (bodies, headers, logs) is
   returned in data fields, never mixed with the tool's own messages.

8. **A new runtime dependency is a discussion, not a commit.** Everything in `dependencies` lands in every
   application that installs the package. The UI and the toolbar are precompiled and ship no runtime
   dependency at all.

9. **Write the full scope.** In code, documentation and issues, the packages are `@apiprofiler/<name>`.
   A different project in the same niche publishes `api-profiler` and `@api-profiler/*`, a hyphen away
   from ours.

## Tests

Each package keeps its tests in `test/`, next to `src/`, as `*.test.ts` files run by Vitest. They import
the sources directly (`../src/x.ts`), and `tsc -b` type-checks them through their own `test/tsconfig.json`,
so a test that no longer compiles fails the gate.

A bug fix comes with the test that fails without it. That is not a formality: it is how a fix survives
the next refactoring.

## Pull requests

- One subject per pull request.
- Fill in the [template](pull_request_template.md), including the `npm run check` result — a pull request
  that does not say whether the gate is green cannot be reviewed.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/), with the package as
  scope when there is one: `feat(core): …`, `fix(express): …`, `docs: …`, `chore: …`, and `feat!:` /
  `fix!:` for a breaking change. One commit per logical change, each one green on its own.
- The code, comments, commit messages and documentation are in English.
- Update the README in the same pull request when you add or change an option, a panel or a public API.
- Rebase on `master` rather than merging it back in.

## Code of conduct

Participation is covered by our [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Contributions are accepted under the [MIT license](../LICENSE) that covers this repository.
