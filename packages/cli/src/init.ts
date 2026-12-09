import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Framework = 'express' | 'fastify' | 'nestjs' | 'hono';
export type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface Manifest {
  readonly name?: string;
  readonly type?: string;
  readonly main?: string;
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

export interface Project {
  readonly root: string;
  readonly manifest: Manifest;
  /** The text of `package.json`, to keep its indentation. */
  readonly manifestText: string;
  readonly manager: Manager;
  readonly framework: Framework | undefined;
}

/** A change to one file, shown before it is written. */
export interface FileChange {
  readonly path: string;
  readonly before: string | null;
  readonly after: string;
  readonly reason: string;
}

export interface Plan {
  readonly changes: readonly FileChange[];
  /** Commands to run, each an argv. */
  readonly install: readonly (readonly string[])[];
  /** What init could not do, and how to do it by hand. */
  readonly notes: readonly string[];
}

/** Reads the project at `root`: its manifest, package manager and framework. */
export function detectProject(root: string): Project {
  const manifestPath = join(root, 'package.json');
  if (!existsSync(manifestPath))
    throw new Error(`No package.json in ${root}: run apiprofiler init at the root of the project.`);
  const manifestText = readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText) as Manifest;
  return {
    root,
    manifest,
    manifestText,
    manager: detectManager(root),
    framework: detectFramework(manifest),
  };
}

function detectManager(root: string): Manager {
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(root, 'bun.lock')) || existsSync(join(root, 'bun.lockb'))) return 'bun';
  return 'npm';
}

export function detectFramework(manifest: Manifest): Framework | undefined {
  const names = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ]);
  if (names.has('@nestjs/core')) return 'nestjs';
  if (names.has('fastify')) return 'fastify';
  if (names.has('hono')) return 'hono';
  if (names.has('express')) return 'express';
  return undefined;
}

/** The files of the project, by path relative to its root. */
export interface ProjectFiles {
  /** The text of a file; nothing when it is missing or a folder. */
  read(path: string): string | undefined;
  exists(path: string): boolean;
}

export function projectFiles(root: string): ProjectFiles {
  return {
    read: (path) => {
      try {
        return readFileSync(join(root, path), 'utf8');
      } catch {
        return undefined;
      }
    },
    exists: (path) => existsSync(join(root, path)),
  };
}

const SOURCE_FOLDERS = ['src/', '', 'app/', 'server/'];
const SOURCE_NAMES = ['server', 'app', 'index', 'main'];
const EXTENSIONS = ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'];

/** Files that may hold the application, the likeliest first. */
export function candidateFiles(manifest: Manifest): string[] {
  const candidates: string[] = [];
  const scripts = manifest.scripts ?? {};
  for (const script of [scripts['dev'], scripts['start:dev'], scripts['start']]) {
    for (const match of script?.matchAll(/([\w./-]+\.(?:[cm]?[jt]s))\b/g) ?? [])
      candidates.push((match[1] ?? '').replace(/^\.\//, ''));
  }
  if (manifest.main !== undefined) candidates.push(manifest.main.replace(/^\.\//, ''));
  for (const folder of SOURCE_FOLDERS) {
    for (const name of SOURCE_NAMES)
      for (const extension of EXTENSIONS) candidates.push(`${folder}${name}${extension}`);
  }
  candidates.push('src/app.module.ts');
  return [...new Set(candidates)];
}

const CREATION: Readonly<Record<Exclude<Framework, 'nestjs'>, RegExp>> = {
  express: /\b(?:const|let|var)\s+(\w+)\s*=\s*(?:express|require\(\s*['"]express['"]\s*\))\s*\(/,
  fastify:
    /\b(?:const|let|var)\s+(\w+)\s*=\s*(?:Fastify|fastify|require\(\s*['"]fastify['"]\s*\))\s*\(/,
  hono: /\b(?:const|let|var)\s+(\w+)\s*=\s*new\s+Hono\s*(?:<[^>]*>)?\s*\(/,
};

const PACKAGES: Readonly<Record<Framework, string>> = {
  express: '@apiprofiler/express',
  fastify: '@apiprofiler/fastify',
  nestjs: '@apiprofiler/nestjs',
  hono: '@apiprofiler/hono',
};

/** Koa, which the preload profiles without an adapter. */
export function usesKoa(manifest: Manifest): boolean {
  return (
    manifest.dependencies?.['koa'] !== undefined || manifest.devDependencies?.['koa'] !== undefined
  );
}

/** The changes `init` proposes, computed from the files; nothing is written here. */
export function planInit(project: Project, files: ProjectFiles): Plan {
  const read = files.read;
  const changes: FileChange[] = [];
  const notes: string[] = [];
  const { framework, manifest } = project;

  if (framework === undefined) {
    notes.push(
      usesKoa(manifest)
        ? 'Koa needs no adapter: the preload profiles it (the route of @koa/router, the middlewares in the timeline), with the UI on http://127.0.0.1:7357/_profiler.'
        : 'No Express, Fastify, NestJS or Hono in package.json: the profiler runs in generic mode (any node:http server), with its UI on http://127.0.0.1:7357/_profiler.',
    );
  } else {
    const change = adapterChange(framework, manifest, read);
    if (change === undefined) {
      notes.push(
        `Could not find where the ${framework} application is created. Add the adapter by hand: ${manualLine(framework)}`,
      );
    } else if (change !== null) {
      changes.push(change);
    }
  }

  const manifestChange = scriptChange(project);
  if (manifestChange === undefined) {
    notes.push(
      'No dev or start script in package.json: run your server with `npx apiprofiler dev -- node <entry>`.',
    );
  } else if (manifestChange !== null) {
    changes.push(manifestChange);
  }

  const gitignore = read('.gitignore');
  if (gitignore === undefined || !/^\/?\.apiprofiler\/?\s*$/m.test(gitignore)) {
    const base =
      gitignore === undefined
        ? ''
        : gitignore.endsWith('\n') || gitignore === ''
          ? gitignore
          : `${gitignore}\n`;
    changes.push({
      path: '.gitignore',
      before: gitignore ?? null,
      after: `${base}.apiprofiler/\n`,
      reason: 'Keep the profiles out of git.',
    });
  }

  changes.push(...agentChanges(files));

  const install: string[][] = [];
  const installed = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ]);
  if (!installed.has('@apiprofiler/cli'))
    install.push(installCommand(project.manager, ['@apiprofiler/cli'], true));
  if (framework !== undefined && !installed.has(PACKAGES[framework]))
    install.push(installCommand(project.manager, [PACKAGES[framework]], false));
  return { changes, install, notes };
}

/** The adapter added where the application is created; null when a file of the project has it. */
function adapterChange(
  framework: Framework,
  manifest: Manifest,
  read: ProjectFiles['read'],
): FileChange | null | undefined {
  for (const path of candidateFiles(manifest)) {
    const source = read(path);
    if (source === undefined) continue;
    if (source.includes(PACKAGES[framework])) return null;
    const after =
      framework === 'nestjs'
        ? addToNestModule(source)
        : addAfterCreation(framework, source, path, manifest);
    if (after !== undefined) {
      return {
        path,
        before: source,
        after,
        reason: `Add the ${framework} adapter: profiles get the route, the handler and the errors, and the UI is served under /_profiler.`,
      };
    }
  }
  return undefined;
}

function addAfterCreation(
  framework: Exclude<Framework, 'nestjs'>,
  source: string,
  path: string,
  manifest: Manifest,
): string | undefined {
  const match = CREATION[framework].exec(source);
  if (match === null)
    return framework === 'fastify' ? addToFastifyPlugin(source, path, manifest) : undefined;
  const variable = match[1] as string;
  const end = statementEnd(source, match.index + match[0].length - 1);
  const lineStart = source.lastIndexOf('\n', match.index) + 1;
  const indent = /^\s*/.exec(source.slice(lineStart))?.[0] ?? '';
  const line =
    framework === 'fastify' ? `${variable}.register(profiler);` : `${variable}.use(profiler());`;
  const withLine = `${source.slice(0, end)}\n${indent}${line}${source.slice(end)}`;
  return addImport(withLine, importLine(framework, isCommonJs(source, path, manifest)));
}

/**
 * A project of fastify-cli creates no Fastify instance: its app.js exports the root plugin,
 * `module.exports = async function (fastify, opts) {` (or `export default`), which fastify start
 * loads. The adapter is registered first in it, so that every route it loads is profiled.
 */
const FASTIFY_PLUGIN =
  /(?:module\.exports\s*=|export\s+default)\s*async\s+function\s*\w*\s*\(\s*(\w+)[^)]*\)\s*(?::\s*[^{]+)?\{/;

function addToFastifyPlugin(source: string, path: string, manifest: Manifest): string | undefined {
  const match = FASTIFY_PLUGIN.exec(source);
  if (match === null) return undefined;
  const at = match.index + match[0].length;
  const withLine = `${source.slice(0, at)}\n  ${match[1] as string}.register(profiler);${source.slice(at)}`;
  return addImport(withLine, importLine('fastify', isCommonJs(source, path, manifest)));
}

function addToNestModule(source: string): string | undefined {
  const decorator = /@Module\(\s*\{/.exec(source);
  if (decorator === null) return undefined;
  const after = source.slice(decorator.index);
  const imports = /imports\s*:\s*\[/.exec(after);
  const objectEnd = statementEnd(source, decorator.index + decorator[0].length - 2);
  let edited: string;
  if (imports !== null && decorator.index + imports.index < objectEnd) {
    const at = decorator.index + imports.index + imports[0].length;
    // `imports: []`, as `nest new` writes it, gets no trailing comma.
    const empty = /^\s*\]/.test(source.slice(at));
    edited = `${source.slice(0, at)}ProfilerModule.forRoot()${empty ? '' : ', '}${source.slice(empty ? source.indexOf(']', at) : at)}`;
  } else {
    const at = decorator.index + decorator[0].length;
    edited = `${source.slice(0, at)}\n  imports: [ProfilerModule.forRoot()],${source.slice(at)}`;
  }
  return addImport(edited, "import { ProfilerModule } from '@apiprofiler/nestjs';");
}

/** Index of the end of the line that closes the parenthesis or brace opened at `open`. */
function statementEnd(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    const character = source[index];
    if (character === '(' || character === '{' || character === '[') depth++;
    else if (character === ')' || character === '}' || character === ']') {
      depth--;
      if (depth === 0) {
        const lineEnd = source.indexOf('\n', index);
        return lineEnd === -1 ? source.length : lineEnd;
      }
    }
  }
  const lineEnd = source.indexOf('\n', open);
  return lineEnd === -1 ? source.length : lineEnd;
}

function importLine(framework: Exclude<Framework, 'nestjs'>, commonJs: boolean): string {
  if (commonJs) return `const { profiler } = require('${PACKAGES[framework]}');`;
  return framework === 'fastify'
    ? `import profiler from '${PACKAGES[framework]}';`
    : `import { profiler } from '${PACKAGES[framework]}';`;
}

function isCommonJs(source: string, path: string, manifest: Manifest): boolean {
  if (/\.c[jt]s$/.test(path)) return true;
  if (/\.m[jt]s$/.test(path) || /^\s*import\s/m.test(source)) return false;
  return /\brequire\(/.test(source) || (path.endsWith('.js') && manifest.type !== 'module');
}

// The pieces of the top of a file, one at a time: a comment, or an import, a require or 'use strict'.
const COMMENT = /\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)/y;
const STATEMENT =
  /\s*(?:['"]use strict['"];?|import\s[^;'"]*?from\s*['"][^'"\n]+['"];?|import\s*['"][^'"\n]+['"];?|(?:const|let|var)\s[^;\n=]*=\s*require\(\s*['"][^'"\n]+['"]\s*\)[^;\n]*;?)/y;

/**
 * Adds an import after the imports and requires at the top of a file: after the last of them, so
 * that a comment above the code that follows stays with it; after the leading comments (a
 * licence) when there is none.
 */
function addImport(source: string, statement: string): string {
  let at = source.startsWith('#!') ? source.indexOf('\n') + 1 : 0;
  let afterComments = at;
  let afterStatements = -1;
  for (;;) {
    COMMENT.lastIndex = at;
    STATEMENT.lastIndex = at;
    if (STATEMENT.test(source)) {
      at = STATEMENT.lastIndex;
      afterStatements = at;
    } else if (COMMENT.test(source)) {
      at = COMMENT.lastIndex;
      if (afterStatements === -1) afterComments = at;
    } else break;
  }
  const end = afterStatements === -1 ? afterComments : afterStatements;
  if (end === 0) return `${statement}\n${source}`;
  return `${source.slice(0, end)}\n${statement}${source.slice(end)}`;
}

function manualLine(framework: Framework): string {
  switch (framework) {
    case 'express':
      return "import { profiler } from '@apiprofiler/express'; app.use(profiler()); before the routes.";
    case 'fastify':
      return "import profiler from '@apiprofiler/fastify'; await app.register(profiler);";
    case 'nestjs':
      return "import { ProfilerModule } from '@apiprofiler/nestjs'; @Module({ imports: [ProfilerModule.forRoot()] }) on the root module.";
    case 'hono':
      return "import { profiler } from '@apiprofiler/hono'; app.use(profiler()); before the routes.";
  }
}

/** The dev script prefixed with `apiprofiler dev --`; null when it already is. */
function scriptChange(project: Project): FileChange | null | undefined {
  const scripts = project.manifest.scripts ?? {};
  // `start:dev` is NestJS's: `nest start --watch`.
  const name = ['dev', 'start:dev', 'start'].find((script) => scripts[script] !== undefined);
  if (name === undefined) return undefined;
  const current = scripts[name] as string;
  if (/\bapiprofiler\s+dev\b/.test(current)) return null;
  const manifest = JSON.parse(project.manifestText) as Record<string, unknown>;
  const updated = {
    ...(manifest['scripts'] as Record<string, string>),
    dev: `apiprofiler dev -- ${current}`,
  };
  manifest['scripts'] = updated;
  const indent = /^\{\s*\n(\s+)"/.exec(project.manifestText)?.[1] ?? '  ';
  return {
    path: 'package.json',
    before: project.manifestText,
    after: `${JSON.stringify(manifest, null, indent)}\n`,
    reason:
      name === 'dev'
        ? 'Start the dev server under the profiler: the instrumentations load before the application.'
        : 'Add a dev script that starts the application under the profiler.',
  };
}

const SERVER = { command: 'npx', args: ['apiprofiler', 'mcp'] };

/** Registers the MCP server for the agents whose configuration the project holds. */
function agentChanges(files: ProjectFiles): FileChange[] {
  const read = files.read;
  const targets: { path: string; key: 'mcpServers' | 'servers'; entry: Record<string, unknown> }[] =
    [];
  if (files.exists('.cursor'))
    targets.push({ path: '.cursor/mcp.json', key: 'mcpServers', entry: SERVER });
  if (files.exists('.vscode'))
    targets.push({ path: '.vscode/mcp.json', key: 'servers', entry: { type: 'stdio', ...SERVER } });
  targets.push({ path: '.mcp.json', key: 'mcpServers', entry: SERVER });

  const changes: FileChange[] = [];
  for (const target of targets) {
    const before = read(target.path);
    let config: Record<string, unknown> = {};
    if (before !== undefined) {
      try {
        config = JSON.parse(before) as Record<string, unknown>;
      } catch {
        continue; // Not JSON we can merge into: leave it to the developer.
      }
    }
    const servers = (config[target.key] as Record<string, unknown> | undefined) ?? {};
    if ('apiprofiler' in servers) continue;
    config = { ...config, [target.key]: { ...servers, apiprofiler: target.entry } };
    changes.push({
      path: target.path,
      before: before ?? null,
      after: `${JSON.stringify(config, null, 2)}\n`,
      reason:
        'Register the MCP server, so that the coding agent reads the profiles (npx apiprofiler mcp).',
    });
  }
  return changes;
}

function installCommand(manager: Manager, packages: readonly string[], dev: boolean): string[] {
  switch (manager) {
    case 'pnpm':
      return ['pnpm', 'add', ...(dev ? ['-D'] : []), ...packages];
    case 'yarn':
      return ['yarn', 'add', ...(dev ? ['-D'] : []), ...packages];
    case 'bun':
      return ['bun', 'add', ...(dev ? ['-d'] : []), ...packages];
    default:
      return ['npm', 'install', ...(dev ? ['--save-dev'] : []), ...packages];
  }
}

/** A short diff of a change: the lines that differ, with two lines of context. */
export function diffOf(change: FileChange): string {
  const before = change.before === null ? [] : change.before.split('\n');
  const after = change.after.split('\n');
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length - 1;
  let endAfter = after.length - 1;
  while (endBefore >= start && endAfter >= start && before[endBefore] === after[endAfter]) {
    endBefore--;
    endAfter--;
  }
  const lines: string[] = [];
  for (let index = Math.max(0, start - 2); index < start; index++) lines.push(`  ${before[index]}`);
  for (let index = start; index <= endBefore; index++) lines.push(`- ${before[index]}`);
  for (let index = start; index <= endAfter; index++) lines.push(`+ ${after[index]}`);
  for (let index = endBefore + 1; index <= Math.min(before.length - 1, endBefore + 2); index++)
    lines.push(`  ${before[index]}`);
  return lines.join('\n');
}
