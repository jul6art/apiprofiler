import { IDE } from './api.ts';

const TEMPLATES: Readonly<Record<string, string>> = {
  vscode: 'vscode://file/{file}:{line}:{column}',
  'vscode-insiders': 'vscode-insiders://file/{file}:{line}:{column}',
  cursor: 'cursor://file/{file}:{line}:{column}',
  windsurf: 'windsurf://file/{file}:{line}:{column}',
  zed: 'zed://file/{file}:{line}:{column}',
  webstorm: 'webstorm://open?file={file}&line={line}&column={column}',
  phpstorm: 'phpstorm://open?file={file}&line={line}&column={column}',
  idea: 'idea://open?file={file}&line={line}&column={column}',
  sublime: 'subl://open?url=file://{file}&line={line}&column={column}',
};

/**
 * Link that opens a file at a line in the developer's editor, or nothing when the file is not
 * a local path. Templates use `{file}`, `{line}` and `{column}`.
 */
export function editorLink(file: string, line: number, column = 1): string | undefined {
  if (!file.startsWith('/') && !/^[A-Za-z]:\\/.test(file)) return undefined;
  const template = TEMPLATES[IDE] ?? (IDE.includes('{file}') ? IDE : TEMPLATES['vscode']) ?? '';
  const link = template
    .replaceAll('{file}', encodeURI(file.replaceAll('\\', '/')))
    .replaceAll('{line}', String(line))
    .replaceAll('{column}', String(column));
  // Never hand an arbitrary scheme to the browser.
  return /^(?:[a-z][a-z0-9+.-]*):\/\//i.test(link) && !/^(?:javascript|data|vbscript):/i.test(link)
    ? link
    : undefined;
}

/** Shortens a path below the current project for display. */
export function shortPath(file: string): string {
  const parts = file.split(/[\\/]/);
  return parts.length > 4 ? `…/${parts.slice(-3).join('/')}` : file;
}
