// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3387: SimilarResultsPane renders intellectual_lineage entries stored as {name, description}
// objects alongside plain strings without throwing. The pane reads everything from the store and
// holds selectedId in useState, so the test drives it the way KeyPointsPane.characterization.test.ts
// drives KeyPointsPane: the store is a plain state object, useState is replaced by slots numbered in
// call order, and the JSX runtime records every element so a test can call the handler of the
// element it names. Rendered on the server renderer; effects do not run.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface El { type: unknown; props: Record<string, unknown>; key: unknown }

const h = vi.hoisted(() => {
  const els: El[] = [];
  const record = (jsx: (...a: unknown[]) => unknown) =>
    (type: unknown, props: Record<string, unknown>, key: unknown, ...rest: unknown[]) => {
      els.push({ type, props, key });
      return jsx(type, props, key, ...rest);
    };
  return { n: 0, slots: new Map<number, unknown>(), state: {} as Record<string, unknown>, els, record };
});

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const useState = (initial: unknown) => {
    const n = (h.n += 1);
    if (!h.slots.has(n)) h.slots.set(n, typeof initial === 'function' ? (initial as () => unknown)() : initial);
    return [h.slots.get(n), (v: unknown) => h.slots.set(n, typeof v === 'function' ? (v as (p: unknown) => unknown)(h.slots.get(n)) : v)];
  };
  return { ...actual, default: { ...actual, useState }, useState };
});
vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const a = await importOriginal<{ jsxDEV: (...x: unknown[]) => unknown }>();
  return { ...a, jsxDEV: h.record(a.jsxDEV) };
});
vi.mock('react/jsx-runtime', async (importOriginal) => {
  const a = await importOriginal<{ jsx: (...x: unknown[]) => unknown; jsxs: (...x: unknown[]) => unknown }>();
  return { ...a, jsx: h.record(a.jsx), jsxs: h.record(a.jsxs) };
});
vi.mock('../store/useStore', () => ({ useStore: (sel: (s: Record<string, unknown>) => unknown) => sel(h.state) }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import SimilarResultsPane from './SimilarResultsPane';

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  h.n = 0;
  h.slots = new Map();
  h.els.length = 0;
  h.state = {
    similarQuery: 'q',
    similarResults: [{ id: 'saf-beliefs-001', score: 0.9 }],
    similarLoading: false,
    similarError: null,
    similarThreshold: 0,
    setSimilarThreshold: vi.fn(),
    clearSimilarSearch: vi.fn(),
    runSimilarSearch: vi.fn(),
    taxonomy: {
      'saf-beliefs-001': {
        id: 'saf-beliefs-001', category: 'Beliefs', label: 'Lineage node', description: 'Its description',
        graph_attributes: { intellectual_lineage: [{ name: 'Object lineage', description: 'd' }, 'String lineage'] },
      },
    },
  };
});

function render(): string {
  h.n = 0;
  h.els.length = 0;
  return renderToStaticMarkup(createElement(SimilarResultsPane));
}

const byClass = (cls: string): El[] =>
  h.els.filter((e) => typeof e.type === 'string' && String(e.props.className ?? '').split(' ').includes(cls));

describe('SimilarResultsPane, t/3387: intellectual_lineage in both stored forms', () => {
  it('renders an object entry by its name and a string entry as-is in the detail panel', () => {
    render();
    const rows = byClass('similar-table-row');
    expect(rows).toHaveLength(1);
    (rows[0].props.onClick as () => void)();
    const html = render();
    expect(html).toContain('Object lineage, String lineage');
    expect(html).not.toContain('[object Object]');
  });
});