const SVG = 'http://www.w3.org/2000/svg';

/** Stroke icons, 24×24, drawn with the current text colour. */
const PATHS: Readonly<Record<string, readonly string[]>> = {
  request: ['M5 12h14', 'M13 6l6 6-6 6'],
  performance: ['M4 6h10', 'M8 12h12', 'M6 18h8'],
  exception: ['M12 3 2 21h20L12 3z', 'M12 10v5', 'M12 18h.01'],
  logs: ['M4 6h16', 'M4 12h16', 'M4 18h10'],
  db: [
    'M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3z',
    'M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6',
    'M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3',
  ],
  http: [
    'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
    'M3 12h18',
    'M12 3c3 3 3 15 0 18',
    'M12 3c-3 3-3 15 0 18',
  ],
  debug: ['m8 9-4 3 4 3', 'm16 9 4 3-4 3'],
  config: [
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    'M12 2v3',
    'M12 19v3',
    'M2 12h3',
    'M19 12h3',
    'M5 5l2 2',
    'M17 17l2 2',
    'M5 19l2-2',
    'M17 7l2-2',
  ],
  routing: ['M12 3v18', 'M5 6h11l3 3-3 3H5z', 'M19 14H8l-3 3 3 3h11z'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4 21c0-4 4-6 8-6s8 2 8 6'],
  custom: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'],
  cache: ['M13 2 4 14h8l-1 8 9-12h-8l1-8z'],
  cpu: [
    'M6 6h12v12H6z',
    'M10 10h4v4h-4z',
    'M9 2v4',
    'M15 2v4',
    'M9 18v4',
    'M15 18v4',
    'M2 9h4',
    'M2 15h4',
    'M18 9h4',
    'M18 15h4',
  ],
  messages: ['M22 2 11 13', 'M22 2 15 22l-4-9-9-4 20-7z'],
  mail: ['M3 5h18v14H3z', 'm3 7 9 6 9-6'],
  validation: ['m9 11 3 3 8-8', 'M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11'],
  views: ['M3 4h18v16H3z', 'M3 9h18', 'M9 9v11'],
  graphql: ['M12 2 21 7v10l-9 5-9-5V7z', 'M12 2 3 17h18z'],
  events: ['M13 2 3 14h9l-1 8 10-12h-9z'],
  realtime: ['M7 7h13l-3-3', 'M17 17H4l3 3'],
  serializer: [
    'M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1',
    'M16 3h1a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2 2 2 0 0 0-2 2v5a2 2 0 0 1-2 2h-1',
  ],
  translation: ['M5 8l6 6', 'M4 14l6-6 2-3', 'M2 5h12', 'M7 2h1', 'M22 22l-5-10-5 10', 'M14 18h6'],
  workflow: [
    'M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    'M18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    'M6 9v3a3 3 0 0 0 3 3h6',
  ],
  migrations: [
    'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z',
    'M4 6v6c0 1.7 3.6 3 8 3',
    'M4 12v6c0 1.7 3.6 3 8 3',
    'M17 14v7',
    'M14 18l3 3 3-3',
  ],
  replay: ['M3 12a9 9 0 1 0 3-6.7', 'M3 3v6h6'],
  download: ['M12 3v12', 'M7 10l5 5 5-5', 'M5 21h14'],
  upload: ['M12 21V9', 'M7 14l5-5 5 5', 'M5 3h14'],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'],
  compare: ['M8 3v18', 'M16 3v18', 'M3 8h5', 'M16 16h5', 'M5 6 3 8l2 2', 'M19 14l2 2-2 2'],
  llm: [
    'M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z',
    'M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z',
  ],
  copy: [
    'M9 9h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H10a1 1 0 0 1-1-1V9z',
    'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  ],
  check: ['M20 6 9 17l-5-5'],
  clock: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 7v5l3 2'],
  memory: [
    'M6 6h12v12H6z',
    'M9 2v4',
    'M15 2v4',
    'M9 18v4',
    'M15 18v4',
    'M2 9h4',
    'M2 15h4',
    'M18 9h4',
    'M18 15h4',
  ],
  search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'm20 20-3.5-3.5'],
  up: ['M12 19V5', 'm5 12 7-7 7 7'],
  redirect: ['M9 14 4 9l5-5', 'M4 9h11a5 5 0 0 1 0 10h-3'],
  keyboard: ['M3 6h18v12H3z', 'M7 10h.01', 'M11 10h.01', 'M15 10h.01', 'M8 14h8'],
};

export function icon(name: keyof typeof PATHS | string, size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  for (const d of PATHS[name] ?? PATHS['custom'] ?? []) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}
