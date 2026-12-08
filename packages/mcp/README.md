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

Tools: `list_profiles`, `get_profile`, `get_panel`, `get_timeline`, `search`, `diagnose`,
`get_config`, `wait_for_profile` and `compare_profiles`. Resources: `apiprofiler://latest`, `apiprofiler://profile/{token}` and
`apiprofiler://profile/{token}/{panel}`. Everything is read only.

Work in progress: nothing is released yet.
