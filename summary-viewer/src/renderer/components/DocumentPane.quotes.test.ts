// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3435: a key point whose verbatim quote is a LIST of passages (1,310 saved key points in 383 of 974
// saved summaries store more than one quote). On main, DocumentPane's locate path calls verbatim.replace
// on the list (normalizedMatch) and the render throws; PdfViewer's seed effect calls verbatim.trim() the
// same way. These tests pin the fixed behaviour: every quote is located and highlighted, an unfindable
// quote does not hide the others, and the quote box shows each quote separately.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ n: 0, init: new Map<number, unknown>(), state: {} as Record<string, unknown> }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const useState = (initial: unknown) => {
    h.n += 1;
    return actual.useState(h.init.has(h.n) ? h.init.get(h.n) : initial);
  };
  return { ...actual, default: { ...actual, useState }, useState };
});
vi.mock('../store/useStore', () => ({ useStore: (sel: (s: Record<string, unknown>) => unknown) => sel(h.state) }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('remark-gfm', () => ({ default: 'GFM-PLUGIN' }));
vi.mock('react-markdown', async () => {
  const { createElement: ce } = await vi.importActual<typeof import('react')>('react');
  return {
    default: (p: { children: string; remarkPlugins?: unknown[] }) =>
      ce('md', { 'data-plugins': (p.remarkPlugins ?? []).join(',') }, p.children),
  };
});
vi.mock('./PdfViewer', async () => {
  const { createElement: ce } = await vi.importActual<typeof import('react')>('react');
  return {
    default: (p: { data?: ArrayBuffer; verbatim?: unknown }) =>
      ce('pdf-viewer', { 'data-verbatim': p.verbatim === undefined ? '(undefined)' : JSON.stringify(p.verbatim) }),
  };
});

import DocumentPane from './DocumentPane';

function setDoc(opts: { snapshot?: string; verbatim?: string | string[] | null; context?: string; sourceType?: string } = {}): void {
  const kp = {
    taxonomy_node_id: null, category: 'Beliefs', point: 'p',
    excerpt_context: opts.context ?? 'the context',
    ...(opts.verbatim !== undefined && opts.verbatim !== null ? { verbatim: opts.verbatim } : {}),
  };
  h.state = {
    selectedKeyPoint: { docId: 'doc-1', pov: 'safetyist', index: 0 },
    summaries: { 'doc-1': { pov_summaries: { safetyist: { key_points: [kp] } } } },
    snapshots: { 'doc-1': opts.snapshot ?? 'plain snapshot text' },
    sources: [{ id: 'doc-1', title: 'The Title', sourceType: opts.sourceType ?? 'web' }],
    documentSearchText: null,
  };
}

// DocumentPane's useState call order (pdfData is the 9th), so a test can inject the PDF bytes.
const S = { searchOpen: 1, searchQuery: 2, searchMode: 3, caseSensitive: 4, matchCount: 5, currentMatch: 6, similarLoading: 7, similarSections: 8, pdfData: 9, ctxMenu: 10 } as const;

function render(initial: Partial<Record<keyof typeof S, unknown>> = {}): string {
  h.n = 0;
  h.init = new Map(Object.entries(initial).map(([k, v]) => [S[k as keyof typeof S], v]));
  return renderToStaticMarkup(createElement(DocumentPane));
}

beforeEach(() => {
  h.state = { selectedKeyPoint: null, summaries: {}, snapshots: {}, sources: [], documentSearchText: null };
});

describe('t/3435: a key point that quotes several passages (verbatim is a list)', () => {
  it('opens instead of throwing: both quotes are highlighted in the text view', () => {
    setDoc({ snapshot: 'alpha TARGET one beta SECOND two', verbatim: ['TARGET', 'SECOND'] });
    const html = renderToStaticMarkup(createElement(DocumentPane));
    expect(html).toContain('highlight-match');
    expect(html.match(/highlight-match/g) ?? []).toHaveLength(2);
  });

  it('a quote that cannot be found does not hide the others', () => {
    setDoc({ snapshot: 'alpha TARGET one', verbatim: ['TARGET', 'absent quote'] });
    const html = renderToStaticMarkup(createElement(DocumentPane));
    expect(html).toContain('highlight-match');
  });

  it('an empty list behaves like no quote', () => {
    setDoc({ snapshot: 'only text', verbatim: [] });
    const html = renderToStaticMarkup(createElement(DocumentPane));
    expect(html).not.toContain('excerpt-quote-stack');
    expect(html).not.toContain('highlight-match');
  });

  it('the single-string shape is unchanged', () => {
    setDoc({ snapshot: 'aaa TARGET bbb', verbatim: 'TARGET' });
    const html = renderToStaticMarkup(createElement(DocumentPane));
    expect(html).toContain('<mark class="highlight-match"><md data-plugins="GFM-PLUGIN">TARGET</md></mark>');
  });

  it('the text view shows every quote separately when none is found', () => {
    setDoc({ snapshot: 'nothing here', verbatim: ['absent one', 'absent two'] });
    const html = render();
    expect(html).toContain('<div class="excerpt-quote-stack" tabindex="0" role="group" aria-label="2 quotes"><blockquote class="excerpt-banner-quote">“absent one”</blockquote><blockquote class="excerpt-banner-quote">“absent two”</blockquote></div>');
  });

  it('the PDF view banner shows the stack, and the highlight note only with more than one quote', () => {
    setDoc({ sourceType: 'pdf', snapshot: 'has QUOTE', verbatim: ['Q1', 'Q2'] });
    const html = render({ pdfData: new ArrayBuffer(7) });
    expect(html).toContain('aria-label="2 quotes"');
    expect(html).toContain('excerpt-pdf-highlight-note');
    expect(html).toContain('Only the first quote found is highlighted in the PDF.');
    setDoc({ sourceType: 'pdf', snapshot: 'has QUOTE', verbatim: 'Q1' });
    expect(render({ pdfData: new ArrayBuffer(7) })).not.toContain('excerpt-pdf-highlight-note');
  });

  it('quotes stored in reverse document order still highlight in document order', () => {
    setDoc({ snapshot: 'beta SECOND alpha TARGET', verbatim: ['TARGET', 'SECOND'] });
    const html = renderToStaticMarkup(createElement(DocumentPane));
    const marks = html.match(/<mark class="highlight-match"><md data-plugins="GFM-PLUGIN">([^<]*)<\/md><\/mark>/g) ?? [];
    expect(marks).toHaveLength(2);
    expect(marks[0]).toContain('>SECOND<');
    expect(marks[1]).toContain('>TARGET<');
  });

  it('adjacent quotes merge into one highlight', () => {
    setDoc({ snapshot: 'ABCD', verbatim: ['AB', 'CD'] });
    const html = renderToStaticMarkup(createElement(DocumentPane));
    expect(html.match(/highlight-match/g) ?? []).toHaveLength(1);
    expect(html).toContain('<mark class="highlight-match"><md data-plugins="GFM-PLUGIN">ABCD</md></mark>');
  });

  it('shows the unfound quotes in the banner when only some are found', () => {
    setDoc({ snapshot: 'alpha TARGET one', verbatim: ['TARGET', 'absent quote'] });
    const html = renderToStaticMarkup(createElement(DocumentPane));
    expect(html).toContain('<mark class="highlight-match"><md data-plugins="GFM-PLUGIN">TARGET</md></mark>');
    expect(html).toContain('<div class="excerpt-quote-stack" tabindex="0" role="group" aria-label="1 quote"><blockquote class="excerpt-banner-quote">“absent quote”</blockquote></div>');
  });
});