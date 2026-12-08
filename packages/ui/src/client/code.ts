import { copyButton } from './copy.ts';
import type { Child } from './dom.ts';
import { h } from './dom.ts';

export type Language = 'sql' | 'json' | 'shell' | 'js' | 'text';

const SQL_KEYWORDS = new Set(
  'select from where and or not in is null like ilike between exists join inner left right full outer cross on using group by order asc desc limit offset having distinct union all insert into values update set delete returning create table alter drop index primary key foreign references default case when then else end as with recursive count sum avg min max coalesce true false begin commit rollback'.split(
    ' ',
  ),
);
const JS_KEYWORDS = new Set(
  'const let var function return if else for while do switch case break continue new throw try catch finally class extends super this import export from await async of in typeof instanceof null undefined true false yield static get set'.split(
    ' ',
  ),
);

const PATTERNS: Readonly<Record<Exclude<Language, 'text'>, RegExp>> = {
  sql: /(--[^\n]*|\/\*.*?\*\/)|('(?:[^']|'')*')|("(?:[^"])*")|(\$\d+|\?|:[A-Za-z_]\w*)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w$]*)/g,
  json: /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b/g,
  shell: /('(?:[^'])*'|"(?:[^"\\]|\\.)*")|(\s--?[A-Za-z][\w-]*)|(^\s*\w+)/gm,
  js: /(\/\/[^\n]*|\/\*.*?\*\/)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/g,
};

/** Highlights one line: plain text nodes and classed spans, never HTML. */
export function highlight(line: string, language: Language): Child[] {
  if (language === 'text') return [line];
  const pattern = new RegExp(PATTERNS[language].source, PATTERNS[language].flags);
  const parts: Child[] = [];
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(line.slice(last, index));
    parts.push(...token(match, language));
    last = index + match[0].length;
  }
  if (last < line.length) parts.push(line.slice(last));
  return parts;
}

function token(match: RegExpMatchArray, language: Language): Child[] {
  const text = match[0];
  const span = (kind: string, value: string = text): HTMLElement =>
    h('span', { class: `tok-${kind}` }, value);
  switch (language) {
    case 'sql':
      if (match[1] !== undefined) return [span('comment')];
      if (match[2] !== undefined) return [span('string')];
      if (match[3] !== undefined) return [span('name')];
      if (match[4] !== undefined) return [span('param')];
      if (match[5] !== undefined) return [span('number')];
      return [SQL_KEYWORDS.has(text.toLowerCase()) ? span('keyword') : span('name')];
    case 'json':
      if (match[1] !== undefined)
        return match[2] !== undefined ? [span('key', match[1]), match[2]] : [span('string')];
      if (match[3] !== undefined) return [span('number')];
      return [span('keyword')];
    case 'shell':
      if (match[1] !== undefined) return [span('string')];
      if (match[2] !== undefined) return [span('param')];
      return [span('keyword')];
    case 'js':
      if (match[1] !== undefined) return [span('comment')];
      if (match[2] !== undefined) return [span('string')];
      if (match[3] !== undefined) return [span('number')];
      return [JS_KEYWORDS.has(text) ? span('keyword') : text];
    default:
      return [text];
  }
}

export interface CodeVariant {
  readonly label: string;
  readonly code: string;
  readonly language: Language;
}

export interface CodeBlockOptions {
  /** Shown in the header: `SQL · postgresql`, `JSON`, `Shell`. */
  readonly title: string;
  readonly variants: readonly CodeVariant[];
  /** Next to the title: the origin of the code, a link to the editor. */
  readonly origin?: Child;
  /** Number the lines from this line; mark `current`. */
  readonly lines?: { readonly first: number; readonly current?: number };
  /** More copy buttons, before the main one. */
  readonly actions?: readonly Node[];
  readonly copyLabel?: string;
  /** Show a Wrap toggle. Defaults to true. */
  readonly wrappable?: boolean;
  readonly className?: string;
}

const texts = new WeakMap<Element, () => string>();

/** The text of the code block an element belongs to, for the `c` shortcut. */
export function codeOf(element: Element | null): string | undefined {
  const block = element?.closest('.codeblock');
  return block === null || block === undefined ? undefined : texts.get(block)?.();
}

/**
 * A code block: a header with its title, origin and buttons, then a real `<pre><code>`. Line
 * numbers stay out of selections and copies.
 */
export function codeBlock(options: CodeBlockOptions): HTMLElement {
  let current = 0;
  const code = h('code');
  const pre = h('pre', {}, code);
  const render = (): void => {
    const variant = options.variants[current];
    if (variant === undefined) return;
    const lines = variant.code.split('\n');
    code.replaceChildren(
      ...lines.map((line, index) => {
        const number = options.lines === undefined ? undefined : options.lines.first + index;
        return h(
          'span',
          {
            class:
              number !== undefined && number === options.lines?.current
                ? 'line is-current'
                : 'line',
          },
          number === undefined
            ? null
            : h('span', { class: 'ln', 'aria-hidden': 'true' }, String(number)),
          highlight(line, variant.language),
          index < lines.length - 1 ? '\n' : null,
        );
      }),
    );
  };
  render();

  const tabs =
    options.variants.length < 2
      ? null
      : h(
          'div',
          { class: 'segmented small', role: 'group', 'aria-label': 'Format' },
          options.variants.map((variant, index) => {
            const button = h(
              'button',
              { type: 'button', 'aria-pressed': String(index === 0) },
              variant.label,
            );
            button.addEventListener('click', () => {
              current = index;
              for (const other of button.parentElement?.children ?? []) {
                other.setAttribute('aria-pressed', String(other === button));
              }
              render();
            });
            return button;
          }),
        );

  const wrap =
    options.wrappable === false
      ? null
      : h(
          'button',
          {
            type: 'button',
            class: 'ghost',
            'aria-pressed': 'false',
            onclick: (event: Event) => {
              const button = event.currentTarget as HTMLButtonElement;
              const wrapped = !pre.classList.contains('is-wrapped');
              pre.classList.toggle('is-wrapped', wrapped);
              button.setAttribute('aria-pressed', String(wrapped));
            },
          },
          'Wrap',
        );

  const read = (): string => options.variants[current]?.code ?? '';
  const block = h(
    'div',
    { class: `codeblock ${options.className ?? ''}`.trim() },
    h(
      'div',
      { class: 'codeblock-head' },
      h('span', { class: 'codeblock-title' }, options.title),
      options.origin === undefined
        ? null
        : h('span', { class: 'codeblock-origin' }, options.origin),
      h('span', { class: 'spacer' }),
      tabs,
      wrap,
      options.actions ?? [],
      copyButton(read, { label: options.copyLabel ?? 'Copy', className: 'primary' }),
    ),
    pre,
  );
  texts.set(block, read);
  return block;
}
