import { BASE } from './api.ts';
import { codeOf } from './code.ts';
import { announce, copyText } from './copy.ts';
import { h } from './dom.ts';

export interface Shortcuts {
  /** `/`: focus the search field. */
  readonly search?: () => void;
  /** `j`, `k`: next and previous item. */
  readonly move?: (step: 1 | -1) => void;
  /** Enter: open the selected item. */
  readonly open?: () => void;
  /** `1` to `9`: the n-th panel. */
  readonly panel?: (index: number) => void;
}

const HELP: readonly (readonly [string, string])[] = [
  ['/', 'Search the profiles'],
  ['j  k', 'Next and previous profile in the list'],
  ['Enter', 'Open the selected profile'],
  ['1 – 9', 'Panels of a profile'],
  ['c', 'Copy the code block under the pointer or the focus'],
  ['l', 'Latest profile'],
  ['?', 'This list'],
];

let lastPointed: Element | null = null;

/** Keyboard shortcuts of the page. Ignored while typing in a field. */
export function installShortcuts(shortcuts: Shortcuts): void {
  document.addEventListener('pointerover', (event) => {
    lastPointed = event.target instanceof Element ? event.target : null;
  });
  document.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-shortcuts]') !== null)
      toggleHelp();
  });
  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target !== null &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
    ) {
      if (event.key === 'Escape') target.blur();
      return;
    }
    const key = event.key;
    if (key === '/' && shortcuts.search !== undefined) {
      event.preventDefault();
      shortcuts.search();
    } else if ((key === 'j' || key === 'k') && shortcuts.move !== undefined) {
      shortcuts.move(key === 'j' ? 1 : -1);
    } else if (key === 'Enter' && shortcuts.open !== undefined && target === document.body) {
      shortcuts.open();
    } else if (/^[1-9]$/.test(key) && shortcuts.panel !== undefined) {
      shortcuts.panel(Number(key) - 1);
    } else if (key === 'c') {
      const text = codeOf(document.activeElement) ?? codeOf(lastPointed);
      if (text !== undefined)
        void copyText(text).then((ok) => announce(ok ? 'Code block copied' : 'The copy failed'));
    } else if (key === 'l') {
      location.href = `${BASE}/latest`;
    } else if (key === '?') {
      toggleHelp();
    }
  });
}

let dialog: HTMLDialogElement | undefined;

function toggleHelp(): void {
  if (dialog === undefined) {
    dialog = h(
      'dialog',
      { class: 'help', 'aria-label': 'Keyboard shortcuts' },
      h('h2', {}, 'Keyboard shortcuts'),
      h(
        'dl',
        {},
        HELP.map(([keys, action]) =>
          h('div', {}, h('dt', {}, h('kbd', {}, keys)), h('dd', {}, action)),
        ),
      ),
      h('button', { type: 'button', class: 'help-close', onclick: () => dialog?.close() }, 'Close'),
    );
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog?.close();
    });
    document.body.appendChild(dialog);
  }
  if (dialog.open) dialog.close();
  else dialog.showModal();
}
