/** Children accepted by `h`: nodes, text (always inserted as text, never as HTML), or nothing. */
export type Child = Node | string | number | null | undefined | false | readonly Child[];

type Attributes = Record<string, string | number | boolean | undefined | ((event: Event) => void)>;

/**
 * Creates an element. Captured data only ever reaches the page through text nodes and
 * attributes: nothing is parsed as HTML.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') {
      element.addEventListener(name.replace(/^on/, '').toLowerCase(), value);
    } else if (name === 'class') {
      element.className = String(value);
    } else if (name === 'style') {
      // Through the CSSOM: the page's CSP refuses style attributes, not style properties.
      element.style.cssText = String(value);
    } else {
      element.setAttribute(name, value === true ? '' : String(value));
    }
  }
  append(element, children);
  return element;
}

export function append(parent: Node, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function replaceChildren(parent: Element, ...children: Child[]): void {
  parent.replaceChildren();
  append(parent, children);
}

const SVG = 'http://www.w3.org/2000/svg';

/** The logo: two braces around three bars, the last one in the accent colour. */
export function logo(size = 28): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('logo');
  const braces = document.createElementNS(SVG, 'g');
  for (const [name, value] of [
    ['fill', 'none'],
    ['stroke', 'currentColor'],
    ['stroke-width', '5'],
    ['stroke-linecap', 'round'],
    ['stroke-linejoin', 'round'],
  ]) {
    braces.setAttribute(name as string, value as string);
  }
  for (const d of [
    'M18 8C11 8 12 15 12 22C12 28 10 32 5 32C10 32 12 36 12 42C12 49 11 56 18 56',
    'M46 8C53 8 52 15 52 22C52 28 54 32 59 32C54 32 52 36 52 42C52 49 53 56 46 56',
  ]) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    braces.appendChild(path);
  }
  svg.appendChild(braces);
  for (const [x, y, width, accent] of [
    [20, 18, 24, false],
    [24, 28.5, 12, false],
    [30, 39, 14, true],
  ] as const) {
    const bar = document.createElementNS(SVG, 'rect');
    for (const [name, value] of [
      ['x', x],
      ['y', y],
      ['width', width],
      ['height', 7],
      ['rx', 3.5],
    ] as const) {
      bar.setAttribute(name, String(value));
    }
    bar.setAttribute('class', accent ? 'logo-accent' : 'logo-ink');
    svg.appendChild(bar);
  }
  return svg;
}
