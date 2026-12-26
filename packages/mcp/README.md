<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/mcp

MCP server of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler for
JavaScript backends: a coding agent reads the same profiles as the developer.

- Over HTTP, served by the application under `/_profiler/mcp` (Streamable HTTP, stateless,
  protocol revision 2026-07-28, 2025-11-25 still accepted).
- Over stdio, with `npx apiprofiler mcp`: it reads the `.apiprofiler/` folder, so the agent keeps
  the profiles when the application is stopped or has just crashed.

Tools, all read only: `list_profiles`, `get_profile`, `get_panel`, `get_timeline`, `search`,
`diagnose`, `get_config`, `get_routes`, `wait_for_profile` and `compare_profiles`. Resources:
`apiprofiler://latest`, `apiprofiler://profile/{token}` and `apiprofiler://profile/{token}/{panel}`.

Two action tools come only when they are enabled (`mcp: { actions: true }` in the profiler's
options, `APIPROFILER_MCP_ACTIONS=1`, or `apiprofiler mcp --actions`): `replay_request` sends a
recorded request again to the local application, on the port it received it on and never the one its
`Host` header names, without its cookies and authorization (with `cpu: true`, the application samples
its CPU: the `cpu` panel of the new profile), and
`explain_query`, over HTTP only, asks PostgreSQL, MySQL or SQLite for a recorded query's plan
without running it. A profile without that port is not replayed: an imported one, one recorded before
1.3.1, or one of Hono under `Deno.serve`, which does not tell it.

Setup, panels and options: the [apiprofiler README](https://github.com/jul6art/apiprofiler#readme).
