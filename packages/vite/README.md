<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/vite

Vite plugin of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler for
JavaScript backends: the toolbar in a frontend served by Vite, listing the calls the page makes to an
API profiled by apiprofiler, each linked to its profile.

```js
// vite.config.js
import { apiprofiler } from '@apiprofiler/vite';

export default { plugins: [apiprofiler()] };
```

The API answers each call with `X-Debug-Token` and `X-Debug-Token-Link`; a cross-origin API exposes
them on its CORS responses. Development only: the plugin does nothing in a build.

Setup, panels and options: the [apiprofiler README](https://github.com/jul6art/apiprofiler#readme).
