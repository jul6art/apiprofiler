import type { SerializedValue } from '@apiprofiler/core';
import type { Child } from './dom.ts';
import { h } from './dom.ts';

const OPEN_DEPTH = 2;

/** Renders a plain JSON value (a body, a custom panel entry) as a collapsible tree. */
export function jsonTree(value: unknown, depth = 0): HTMLElement {
  if (value === null || typeof value !== 'object') return scalar(value);
  const entries: [string, unknown][] = Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value as Record<string, unknown>);
  const label = Array.isArray(value) ? `Array(${entries.length})` : `{${entries.length}}`;
  return branch(
    label,
    entries.map(([key, item]) => [key, jsonTree(item, depth + 1)]),
    depth,
  );
}

/** Renders a serialized value (a dump, a log argument) as a collapsible tree. */
export function valueTree(value: SerializedValue, depth = 0): HTMLElement {
  if (value === null || typeof value !== 'object') return scalar(value);
  switch (value.t) {
    case 'undefined':
      return h('span', { class: 'v-null' }, 'undefined');
    case 'number':
    case 'bigint':
      return h(
        'span',
        { class: 'v-number' },
        value.t === 'bigint' ? `${value.value}n` : value.value,
      );
    case 'symbol':
    case 'regexp':
    case 'date':
      return h('span', { class: 'v-special' }, value.value);
    case 'string':
      return h(
        'span',
        { class: 'v-string' },
        JSON.stringify(value.value),
        h('span', { class: 'v-meta' }, ` … ${value.length} characters`),
      );
    case 'function':
      return h('span', { class: 'v-special' }, `ƒ ${value.name || 'anonymous'}()`);
    case 'buffer':
      return h('span', { class: 'v-special' }, `Buffer(${value.length}) ${value.preview}`);
    case 'error':
      return branch(
        `${value.name}: ${value.message}`,
        value.stack === undefined ? [] : [['stack', h('pre', { class: 'v-stack' }, value.stack)]],
        depth,
      );
    case 'circular':
      return h('span', { class: 'v-meta' }, '[circular]');
    case 'getter':
      return h('span', { class: 'v-meta' }, '[Getter]');
    case 'depth':
      return h('span', { class: 'v-meta' }, `[${value.class ?? 'Object'}: too deep]`);
    case 'redacted':
      return h('span', { class: 'v-redacted' }, '[redacted]');
    case 'array':
    case 'set': {
      const items: [string, HTMLElement][] = value.items.map((item, index) => [
        String(index),
        valueTree(item, depth + 1),
      ]);
      return branch(
        `${value.t === 'set' ? 'Set' : 'Array'}(${value.items.length + (value.more ?? 0)})`,
        items,
        depth,
        value.more,
      );
    }
    case 'map': {
      const entries: [string, HTMLElement][] = value.entries.map(([key, item]) => [
        typeof key === 'string' ? key : JSON.stringify(key),
        valueTree(item, depth + 1),
      ]);
      return branch(`Map(${value.entries.length + (value.more ?? 0)})`, entries, depth, value.more);
    }
    case 'object': {
      const props: [string, HTMLElement][] = Object.entries(value.props).map(([key, item]) => [
        key,
        valueTree(item, depth + 1),
      ]);
      return branch(
        `${value.class ?? ''} {${props.length + (value.more ?? 0)}}`.trim(),
        props,
        depth,
        value.more,
      );
    }
  }
}

function scalar(value: unknown): HTMLElement {
  if (typeof value === 'string') return h('span', { class: 'v-string' }, JSON.stringify(value));
  if (typeof value === 'number') return h('span', { class: 'v-number' }, String(value));
  if (typeof value === 'boolean') return h('span', { class: 'v-boolean' }, String(value));
  return h('span', { class: 'v-null' }, value === undefined ? 'undefined' : 'null');
}

function branch(
  label: string,
  entries: readonly (readonly [string, HTMLElement])[],
  depth: number,
  more?: number,
): HTMLElement {
  if (entries.length === 0 && more === undefined) return h('span', { class: 'v-meta' }, label);
  const rows: Child[] = entries.map(([key, element]) =>
    h('div', { class: 'v-row' }, h('span', { class: 'v-key' }, key), ': ', element),
  );
  if (more !== undefined) rows.push(h('div', { class: 'v-row v-meta' }, `… ${more} more`));
  return h(
    'details',
    { class: 'v-tree', open: depth < OPEN_DEPTH },
    h('summary', {}, label),
    h('div', { class: 'v-children' }, rows),
  );
}
