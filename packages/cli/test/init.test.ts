import { describe, expect, it } from 'vitest';
import type { Manifest, Project, ProjectFiles } from '../src/init.ts';
import { candidateFiles, detectFramework, diffOf, planInit } from '../src/init.ts';

function project(manifest: Manifest, manager: Project['manager'] = 'npm'): Project {
  return {
    root: '/app',
    manifest,
    manifestText: `${JSON.stringify(manifest, null, 2)}\n`,
    manager,
    framework: detectFramework(manifest),
  };
}

function files(contents: Record<string, string>, folders: string[] = []): ProjectFiles {
  return {
    read: (path) => contents[path],
    exists: (path) => path in contents || folders.includes(path),
  };
}

const changed = (plan: ReturnType<typeof planInit>, path: string): string | undefined =>
  plan.changes.find((change) => change.path === path)?.after;

describe('apiprofiler init', () => {
  it('adds the Express adapter right after the app is created, and its import after the others', () => {
    const source = [
      "import express from 'express';",
      "import { router } from './routes.js';",
      '',
      'const app = express();',
      'app.use(express.json());',
      "app.use('/api', router);",
      '',
    ].join('\n');
    const plan = planInit(
      project({
        type: 'module',
        dependencies: { express: '^5' },
        scripts: { dev: 'node --watch src/server.js' },
      }),
      files({ 'src/server.js': source }),
    );
    expect(changed(plan, 'src/server.js')).toBe(
      [
        "import express from 'express';",
        "import { router } from './routes.js';",
        "import { profiler } from '@apiprofiler/express';",
        '',
        'const app = express();',
        'app.use(profiler());',
        'app.use(express.json());',
        "app.use('/api', router);",
        '',
      ].join('\n'),
    );
    expect(JSON.parse(changed(plan, 'package.json') ?? '{}').scripts.dev).toBe(
      'apiprofiler dev -- node --watch src/server.js',
    );
    expect(plan.install).toEqual([
      ['npm', 'install', '--save-dev', '@apiprofiler/cli'],
      ['npm', 'install', '@apiprofiler/express'],
    ]);
  });

  it('writes a require in a CommonJS file and registers the Fastify plugin after a multi-line creation', () => {
    const source = [
      "'use strict';",
      "const Fastify = require('fastify');",
      'const server = Fastify({',
      '  logger: true,',
      '});',
      "server.get('/', async () => 'ok');",
    ].join('\n');
    const plan = planInit(
      project({ dependencies: { fastify: '^5' }, scripts: { start: 'node index.js' } }, 'pnpm'),
      files({ 'index.js': source }),
    );
    expect(changed(plan, 'index.js')).toBe(
      [
        "'use strict';",
        "const Fastify = require('fastify');",
        "const { profiler } = require('@apiprofiler/fastify');",
        'const server = Fastify({',
        '  logger: true,',
        '});',
        'server.register(profiler);',
        "server.get('/', async () => 'ok');",
      ].join('\n'),
    );
    expect(JSON.parse(changed(plan, 'package.json') ?? '{}').scripts).toEqual({
      start: 'node index.js',
      dev: 'apiprofiler dev -- node index.js',
    });
    expect(plan.install[0]).toEqual(['pnpm', 'add', '-D', '@apiprofiler/cli']);
  });

  it('imports the NestJS module into the root module', () => {
    const source = [
      "import { Module } from '@nestjs/common';",
      "import { UsersModule } from './users/users.module';",
      '',
      '@Module({',
      '  imports: [UsersModule],',
      '  controllers: [],',
      '})',
      'export class AppModule {}',
    ].join('\n');
    const plan = planInit(
      project({
        dependencies: { '@nestjs/core': '^11', '@nestjs/common': '^11' },
        scripts: { dev: 'nest start --watch' },
      }),
      files({ 'src/app.module.ts': source }),
    );
    expect(changed(plan, 'src/app.module.ts')).toContain(
      '  imports: [ProfilerModule.forRoot(), UsersModule],',
    );
    expect(changed(plan, 'src/app.module.ts')).toContain(
      "import { UsersModule } from './users/users.module';\nimport { ProfilerModule } from '@apiprofiler/nestjs';",
    );
  });

  it('sets up a project as `nest new` makes it: imports: [] and start:dev', () => {
    const plan = planInit(
      project({
        dependencies: { '@nestjs/core': '^11', '@nestjs/common': '^11' },
        scripts: {
          build: 'nest build',
          start: 'nest start',
          'start:dev': 'nest start --watch',
          'start:prod': 'node dist/main',
        },
      }),
      files({
        'src/app.module.ts': [
          "import { Module } from '@nestjs/common';",
          "import { AppController } from './app.controller';",
          '',
          '@Module({',
          '  imports: [],',
          '  controllers: [AppController],',
          '})',
          'export class AppModule {}',
        ].join('\n'),
      }),
    );
    expect(changed(plan, 'src/app.module.ts')).toContain(
      '@Module({\n  imports: [ProfilerModule.forRoot()],\n  controllers: [AppController],',
    );
    expect(JSON.parse(changed(plan, 'package.json') ?? '{}').scripts).toMatchObject({
      'start:dev': 'nest start --watch',
      dev: 'apiprofiler dev -- nest start --watch',
    });
  });

  it('tells a Koa project that the preload profiles it without an adapter', () => {
    const plan = planInit(
      project({ type: 'module', dependencies: { koa: '^3' }, scripts: { dev: 'node server.js' } }),
      files({ 'server.js': "import Koa from 'koa';\nconst app = new Koa();\n" }),
    );
    expect(plan.notes[0]).toMatch(/^Koa needs no adapter: the preload profiles it/);
    expect(plan.changes.map((change) => change.path)).toEqual([
      'package.json',
      '.gitignore',
      '.mcp.json',
    ]);
  });

  it('registers the adapter first in the root plugin of a fastify-cli project', () => {
    const source = [
      "'use strict'",
      '',
      "const path = require('node:path')",
      "const AutoLoad = require('@fastify/autoload')",
      '',
      '// Pass --options via CLI arguments in command to enable these options.',
      'const options = {}',
      '',
      'module.exports = async function (fastify, opts) {',
      '  // Place here your custom code!',
      "  fastify.register(AutoLoad, { dir: path.join(__dirname, 'routes') })",
      '}',
    ].join('\n');
    const plan = planInit(
      project({
        dependencies: { fastify: '^5', 'fastify-cli': '^7' },
        scripts: {
          start: 'fastify start -l info app.js',
          dev: 'fastify start -w -l info -P app.js',
        },
      }),
      files({ 'app.js': source }),
    );
    expect(changed(plan, 'app.js')).toBe(
      [
        "'use strict'",
        '',
        "const path = require('node:path')",
        "const AutoLoad = require('@fastify/autoload')",
        "const { profiler } = require('@apiprofiler/fastify');",
        '',
        '// Pass --options via CLI arguments in command to enable these options.',
        'const options = {}',
        '',
        'module.exports = async function (fastify, opts) {',
        '  fastify.register(profiler);',
        '  // Place here your custom code!',
        "  fastify.register(AutoLoad, { dir: path.join(__dirname, 'routes') })",
        '}',
      ].join('\n'),
    );
    // Its ES module form, typed.
    const typed = planInit(
      project({ type: 'module', dependencies: { fastify: '^5' } }),
      files({
        'app.ts':
          "import AutoLoad from '@fastify/autoload'\n\nexport default async function app (fastify: FastifyInstance, opts: object): Promise<void> {\n  fastify.register(AutoLoad, {})\n}\n",
      }),
    );
    expect(changed(typed, 'app.ts')).toBe(
      "import AutoLoad from '@fastify/autoload'\nimport profiler from '@apiprofiler/fastify';\n\nexport default async function app (fastify: FastifyInstance, opts: object): Promise<void> {\n  fastify.register(profiler);\n  fastify.register(AutoLoad, {})\n}\n",
    );
  });

  it('adds an imports list to a NestJS module that has none', () => {
    const plan = planInit(
      project({ dependencies: { '@nestjs/core': '^11' } }),
      files({
        'src/app.module.ts':
          "import { Module } from '@nestjs/common';\n\n@Module({\n  controllers: [],\n})\nexport class AppModule {}\n",
      }),
    );
    expect(changed(plan, 'src/app.module.ts')).toContain(
      '@Module({\n  imports: [ProfilerModule.forRoot()],\n  controllers: [],',
    );
  });

  it('adds the Hono middleware to a typed app', () => {
    const plan = planInit(
      project({ type: 'module', dependencies: { hono: '^4' } }),
      files({
        'src/index.ts':
          "import { Hono } from 'hono';\nconst app = new Hono<{ Bindings: Env }>();\napp.get('/', (c) => c.text('ok'));\n",
      }),
    );
    expect(changed(plan, 'src/index.ts')).toBe(
      "import { Hono } from 'hono';\nimport { profiler } from '@apiprofiler/hono';\nconst app = new Hono<{ Bindings: Env }>();\napp.use(profiler());\napp.get('/', (c) => c.text('ok'));\n",
    );
  });

  it('ignores the profiles in git, and registers the MCP server for the agents found', () => {
    const plan = planInit(
      project({ dependencies: {} }),
      files({ '.gitignore': 'node_modules', '.vscode/mcp.json': '{"servers":{"other":{}}}' }, [
        '.vscode',
        '.cursor',
      ]),
    );
    expect(changed(plan, '.gitignore')).toBe('node_modules\n.apiprofiler/\n');
    expect(JSON.parse(changed(plan, '.mcp.json') ?? '{}')).toEqual({
      mcpServers: { apiprofiler: { command: 'npx', args: ['apiprofiler', 'mcp'] } },
    });
    expect(JSON.parse(changed(plan, '.vscode/mcp.json') ?? '{}')).toEqual({
      servers: {
        other: {},
        apiprofiler: { type: 'stdio', command: 'npx', args: ['apiprofiler', 'mcp'] },
      },
    });
    expect(changed(plan, '.cursor/mcp.json')).toBeDefined();
    expect(plan.notes[0]).toMatch(/generic mode/);
  });

  it('changes nothing twice', () => {
    const manifest = {
      dependencies: { express: '^5', '@apiprofiler/express': '0.1.0' },
      devDependencies: { '@apiprofiler/cli': '0.1.0' },
      scripts: { dev: 'apiprofiler dev -- node app.js' },
    };
    const plan = planInit(
      project(manifest),
      files({
        'app.js':
          "const express = require('express');\nconst { profiler } = require('@apiprofiler/express');\nconst app = express();\napp.use(profiler());\n",
        '.gitignore': 'node_modules/\n.apiprofiler/\n',
        '.mcp.json': '{"mcpServers":{"apiprofiler":{}}}',
      }),
    );
    expect(plan.changes).toEqual([]);
    expect(plan.install).toEqual([]);
    // The adapter is there: nothing to add by hand.
    expect(plan.notes.filter((note) => note.startsWith('Could not find'))).toEqual([]);
  });

  it('says what it could not do', () => {
    const plan = planInit(project({ dependencies: { express: '^5' } }), files({}));
    expect(
      plan.notes.some((note) =>
        note.startsWith('Could not find where the express application is created'),
      ),
    ).toBe(true);
  });

  it('looks first at the files the scripts name', () => {
    expect(
      candidateFiles({
        scripts: { dev: 'tsx watch ./apps/api/main.ts' },
        main: 'lib/index.js',
      }).slice(0, 2),
    ).toEqual(['apps/api/main.ts', 'lib/index.js']);
  });

  it('shows a change as a short diff', () => {
    expect(
      diffOf({
        path: 'a',
        before: 'one\ntwo\nthree\nfour',
        after: 'one\ntwo\nadded\nthree\nfour',
        reason: '',
      }),
    ).toBe('  one\n  two\n+ added\n  three\n  four');
  });
});
