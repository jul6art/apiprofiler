<p align="center">
  <img src="https://raw.githubusercontent.com/jul6art/apiprofiler/master/.github/assets/logo.svg" width="96" height="96" alt="apiprofiler logo">
</p>

# @apiprofiler/nestjs

NestJS module of [apiprofiler](https://github.com/jul6art/apiprofiler), a per-request profiler for
JavaScript backends, with a toolbar, a web UI and an MCP server.

```ts
import { ProfilerModule } from '@apiprofiler/nestjs';

@Module({ imports: [ProfilerModule.forRoot()] })
export class AppModule {}
```

The module adds what only NestJS knows to each profile (route, controller and method, errors, the
decision of each guard, the inputs pipes refused) and serves the profiler under `/_profiler`. NestJS
10 to 12, on Express or Fastify.

Setup, panels and options: the [apiprofiler README](https://github.com/jul6art/apiprofiler#readme).
