import { h } from './dom.ts';
import { icon } from './icons.ts';

const FEEDBACK_MS = 1500;
let announcer: HTMLElement | undefined;

/** Says something once to screen readers, politely. */
export function announce(message: string): void {
  if (announcer === undefined) {
    announcer = h('div', { class: 'visually-hidden', 'aria-live': 'polite', role: 'status' });
    document.body.appendChild(announcer);
  }
  announcer.textContent = '';
  window.setTimeout(() => {
    if (announcer !== undefined) announcer.textContent = message;
  }, 50);
}

/** Puts text on the clipboard; falls back to a selection where the Clipboard API is missing. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard !== undefined && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused (permissions, focus): try the selection below.
  }
  const area = h('textarea', { class: 'visually-hidden', 'aria-hidden': 'true' });
  area.value = text;
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

export interface CopyButtonOptions {
  readonly label?: string;
  readonly copiedLabel?: string;
  /** What the screen reader hears after the copy. */
  readonly announcement?: string;
  /** An icon-only button: its label becomes its accessible name. */
  readonly iconOnly?: boolean;
  readonly className?: string;
}

/**
 * A button that copies the text `read` returns when clicked. It says "Copied" for a moment,
 * and announces it.
 */
export function copyButton(read: () => string, options: CopyButtonOptions = {}): HTMLButtonElement {
  const label = options.label ?? 'Copy';
  const copiedLabel = options.copiedLabel ?? 'Copied';
  const text = h('span', {}, label);
  const button = h(
    'button',
    {
      type: 'button',
      class:
        `copy ${options.iconOnly === true ? 'copy-icon' : ''} ${options.className ?? ''}`.trim(),
      title: options.iconOnly === true ? label : undefined,
      'aria-label': options.iconOnly === true ? label : undefined,
    },
    icon('copy', 13),
    options.iconOnly === true ? null : text,
  );
  let timer: number | undefined;
  button.addEventListener('click', async (event) => {
    event.stopPropagation();
    const ok = await copyText(read());
    window.clearTimeout(timer);
    button.classList.toggle('is-copied', ok);
    button.classList.toggle('is-failed', !ok);
    button.replaceChildren(
      icon(ok ? 'check' : 'copy', 13),
      options.iconOnly === true ? '' : ok ? copiedLabel : 'Copy failed',
    );
    announce(ok ? (options.announcement ?? 'Copied to the clipboard') : 'The copy failed');
    timer = window.setTimeout(() => {
      button.classList.remove('is-copied', 'is-failed');
      button.replaceChildren(icon('copy', 13), options.iconOnly === true ? '' : text);
    }, FEEDBACK_MS);
  });
  return button;
}

/** An identifier (token, URL, path) with its copy icon. */
export function chip(value: string, label = 'Copy'): HTMLElement {
  return h(
    'span',
    { class: 'chip' },
    h('code', {}, value),
    copyButton(() => value, { label: `${label}: ${value}`, iconOnly: true }),
  );
}
