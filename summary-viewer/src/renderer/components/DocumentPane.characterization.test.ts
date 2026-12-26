// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2201: characterization of DocumentPane's render and of its verbatim-quote location (the renderedContent memo), as they are on
// main, written BEFORE their refactor. Rendered for real on the server renderer (no DOM; effects do not run), with stand-ins:
// - the store is a plain state object read through the component's selectors;
// - ReactMarkdown and PdfViewer render a bare tag, so the exact before / match / after slices and PdfViewer's props show in the markup;
// - useState is wrapped so a test can give the component's state an initial value by its call order (1 searchOpen, 2 searchQuery,
//   3 searchMode, 4 caseSensitive, 5 matchCount, 6 currentMatch, 7 similarLoading, 8 similarSections, 9 pdfData, 10 ctxMenu). This
//   reaches the branches that only a click or an effect opens (the search bar, the PDF view, the context menu, the similar chips).
//   A refactor must keep the hooks in this order (React requires it anyway).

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
    default: (p: { data: ArrayBuffer; verbatim?: string | string[] }) =>
      ce('pdf-viewer', { 'data-bytes': String(p.data.byteLength), 'data-verbatim': p.verbatim === undefined ? '(undefined)' : p.verbatim }),
  };
});

import DocumentPane from './DocumentPane';

const S = { searchOpen: 1, searchQuery: 2, searchMode: 3, caseSensitive: 4, matchCount: 5, currentMatch: 6, similarLoading: 7, similarSections: 8, pdfData: 9, ctxMenu: 10 } as const;

function render(initial: Partial<Record<keyof typeof S, unknown>> = {}): string {
  h.n = 0;
  h.init = new Map(Object.entries(initial).map(([k, v]) => [S[k as keyof typeof S], v]));
  return renderToStaticMarkup(createElement(DocumentPane));
}

const md = (text: string): string => `<md data-plugins="GFM-PLUGIN">${text}</md>`;
const esc = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
/** The snapshot-text block the component renders for a split. */
const split = (before: string, match: string, after: string): string =>
  `<div class="snapshot-text">${md(esc(before))}${match ? `<mark class="highlight-match">${md(esc(match))}</mark>` : ''}${md(esc(after))}</div>`;

function setDoc(opts: { snapshot?: string; verbatim?: string | string[] | null; context?: string; title?: string | null; sourceType?: string; kp?: boolean; search?: string | null } = {}): void {
  const kp = { taxonomy_node_id: null, category: 'Beliefs', point: 'p', excerpt_context: opts.context ?? 'the context', ...(opts.verbatim ? { verbatim: opts.verbatim } : {}) };
  h.state = {
    selectedKeyPoint: { docId: 'doc-1', pov: 'safetyist', index: 0 },
    summaries: opts.kp === false ? {} : { 'doc-1': { pov_summaries: { safetyist: { key_points: [kp] } } } },
    snapshots: opts.snapshot === undefined ? { 'doc-1': 'plain snapshot text' } : { 'doc-1': opts.snapshot },
    sources: opts.title === null ? [] : [{ id: 'doc-1', title: opts.title ?? 'The Title', sourceType: opts.sourceType ?? 'web' }],
    documentSearchText: opts.search ?? null,
  };
}

beforeEach(() => {
  h.state = { selectedKeyPoint: null, summaries: {}, snapshots: {}, sources: [], documentSearchText: null };
});

describe('DocumentPane: nothing selected', () => {
  it('renders only the empty state', () => {
    expect(render()).toBe('<div class="pane-header"><h2>Document</h2></div><div class="pane-body"><div class="empty-state">Click a key point, claim, or concept to view its source document</div></div>');
  });
});

describe('DocumentPane: where the verbatim quote is found (renderedContent)', () => {
  it('an exact match splits around the first occurrence', () => {
    setDoc({ snapshot: 'aaa TARGET bbb TARGET', verbatim: 'TARGET' });
    expect(render()).toContain(split('aaa ', 'TARGET', ' bbb TARGET'));
  });

  it('a match only after collapsing whitespace maps back to the original runs', () => {
    setDoc({ snapshot: 'x  alpha   beta  y', verbatim: 'alpha beta' });
    expect(render()).toContain(split('x  ', 'alpha   beta', '  y'));
  });

  it('a whitespace run at the start and a newline run inside the quote', () => {
    setDoc({ snapshot: '  lead\n\n  word end', verbatim: 'lead word' });
    expect(render()).toContain(split('  ', 'lead\n\n  word', ' end'));
  });

  // t/2269: the map back from collapsed to original positions used to step two characters past a lone whitespace character, so every
  // single space before or inside the quote shifted the highlight one character right. A lone one now counts as one, like a run.
  it('a quote with more whitespace than the source (single spaces in the source)', () => {
    setDoc({ snapshot: 'pre alpha beta post', verbatim: 'alpha  \t beta' });
    expect(render()).toContain(split('pre ', 'alpha beta', ' post'));
  });

  it('a lone whitespace character inside the quote', () => {
    setDoc({ snapshot: 'a\tb c', verbatim: 'a b' });
    expect(render()).toContain(split('', 'a\tb', ' c'));
  });

  it('lone whitespace before the quote and inside it, and a lone one at its end', () => {
    setDoc({ snapshot: 'one two three four five', verbatim: 'two  three four ' });
    expect(render()).toContain(split('one ', 'two three four ', 'five'));
  });

  it('lone and multiple whitespace mixed before and inside the quote', () => {
    setDoc({ snapshot: 'a b  c d   e f', verbatim: 'c  d e' });
    expect(render()).toContain(split('a b  ', 'c d   e', ' f'));
  });

  it('a quote ending at the end of the text', () => {
    setDoc({ snapshot: 'start  the end', verbatim: 'start the end' });
    expect(render()).toContain(split('', 'start  the end', ''));
  });

  it('falls back to the first 80 characters, and then takes the quote\'s full length', () => {
    const head = 'H'.repeat(80);
    setDoc({ snapshot: `before ${head}TAIL-IN-SOURCE and more`, verbatim: `${head}DIFFERENT` });
    const start = 'before '.length;
    const snap = `before ${head}TAIL-IN-SOURCE and more`;
    expect(render()).toContain(split(snap.slice(0, start), snap.slice(start, start + 89), snap.slice(start + 89)));
  });

  it('no match at all keeps the whole text before, with no mark', () => {
    setDoc({ snapshot: 'nothing here', verbatim: 'absent quote' });
    expect(render()).toContain(split('nothing here', '', ''));
  });

  it('no verbatim on the key point keeps the whole text before', () => {
    setDoc({ snapshot: 'only text', verbatim: null });
    expect(render()).toContain(split('only text', '', ''));
  });

  it('no snapshot renders the no-snapshot notice and no snapshot block', () => {
    setDoc({ snapshot: '', verbatim: 'q' });
    const html = render();
    expect(html).toContain('<div class="empty-state">No snapshot available for this source</div>');
    expect(html).not.toContain('snapshot-text');
  });

  it('a missing snapshot entry is the same as an empty one', () => {
    setDoc({ verbatim: 'q' });
    h.state.snapshots = {};
    expect(render()).toContain('No snapshot available for this source');
  });
});

describe('DocumentPane: the header and the excerpt banner', () => {
  it('uses the source title, else the doc id', () => {
    setDoc({ title: 'My Source' });
    expect(render()).toMatch(/^<div class="pane-header"><h2>My Source<\/h2><div class="doc-search-controls">/);
    setDoc({ title: null });
    expect(render()).toContain('<h2>doc-1</h2>');
    setDoc({ title: '' });
    expect(render()).toContain('<h2>doc-1</h2>');
  });

  it('shows the context, and the quote only when it was not found in the text', () => {
    setDoc({ snapshot: 'has QUOTE inside', verbatim: 'QUOTE', context: 'ctx one' });
    const found = render();
    expect(found).toContain('<div class="excerpt-banner"><div class="excerpt-banner-label">Excerpt Context</div><div class="excerpt-banner-context">ctx one</div></div>');
    setDoc({ snapshot: 'elsewhere', verbatim: 'QUOTE', context: 'ctx two' });
    expect(render()).toContain('<div class="excerpt-banner"><div class="excerpt-banner-label">Excerpt Context</div><div class="excerpt-banner-context">ctx two</div><div class="excerpt-quote-stack" tabindex="0" role="group" aria-label="1 quote"><blockquote class="excerpt-banner-quote">“QUOTE”</blockquote></div></div>');
  });

  it('no banner without key point data: no summary, no pov, or an index past the end', () => {
    setDoc({ kp: false });
    expect(render()).not.toContain('excerpt-banner');
    setDoc({});
    h.state.selectedKeyPoint = { docId: 'doc-1', pov: 'skeptic', index: 0 };
    expect(render()).not.toContain('excerpt-banner');
    setDoc({});
    h.state.selectedKeyPoint = { docId: 'doc-1', pov: 'safetyist', index: 3 };
    expect(render()).not.toContain('excerpt-banner');
  });

  it('a closed search shows the toggle button', () => {
    setDoc({});
    expect(render()).toContain('<div class="doc-search-controls"><button class="doc-search-toggle" title="Find in document (Ctrl+F)">🔍</button></div>');
  });

  it('the document body, and no context menu or similar bar by default', () => {
    setDoc({});
    const html = render();
    expect(html).toContain('<div class="pane-body document-body">');
    expect(html).not.toContain('doc-context-menu');
    expect(html).not.toContain('similar-results-bar');
  });
});

describe('DocumentPane: the PDF view', () => {
  const bytes = new ArrayBuffer(7);

  it('a pdf source with bytes renders the viewer and the banner with the quote, and no search controls', () => {
    setDoc({ sourceType: 'pdf', snapshot: 'has QUOTE', verbatim: 'QUOTE', context: 'pc' });
    expect(render({ pdfData: bytes })).toBe('<div class="pane-header"><h2>The Title</h2></div><div class="excerpt-banner"><div class="excerpt-banner-label">Excerpt Context</div><div class="excerpt-banner-context">pc</div><div class="excerpt-quote-stack" tabindex="0" role="group" aria-label="1 quote"><blockquote class="excerpt-banner-quote">“QUOTE”</blockquote></div></div><pdf-viewer data-bytes="7" data-verbatim="QUOTE"></pdf-viewer>');
  });

  it('without key point data: no banner, and verbatim undefined; the doc id when there is no title', () => {
    setDoc({ sourceType: 'pdf', kp: false });
    expect(render({ pdfData: bytes })).toBe('<div class="pane-header"><h2>The Title</h2></div><pdf-viewer data-bytes="7" data-verbatim="(undefined)"></pdf-viewer>');
    setDoc({ sourceType: 'pdf', verbatim: null, context: 'c' });
    expect(render({ pdfData: bytes })).toBe('<div class="pane-header"><h2>The Title</h2></div><div class="excerpt-banner"><div class="excerpt-banner-label">Excerpt Context</div><div class="excerpt-banner-context">c</div></div><pdf-viewer data-bytes="7" data-verbatim="(undefined)"></pdf-viewer>');
    setDoc({ sourceType: 'pdf', title: '' });
    expect(render({ pdfData: bytes })).toContain('<h2>doc-1</h2>');
  });

  it('a pdf source without bytes, or bytes for a non-pdf source, renders the Markdown view', () => {
    setDoc({ sourceType: 'pdf' });
    expect(render()).toContain('snapshot-text');
    setDoc({ sourceType: 'web' });
    const html = render({ pdfData: bytes });
    expect(html).toContain('snapshot-text');
    expect(html).not.toContain('pdf-viewer');
  });
});

describe('DocumentPane: the open search bar', () => {
  const bar = (initial: Partial<Record<keyof typeof S, unknown>>): string => {
    setDoc({});
    const html = render({ searchOpen: true, ...initial });
    const m = /<div class="doc-search-bar">.*?<\/div>/.exec(html);
    expect(m, html).not.toBeNull();
    return m![0];
  };

  it('in a text mode: the input, the mode select, the case button and the nav buttons', () => {
    expect(bar({ searchQuery: 'abc', matchCount: 4, currentMatch: 1 })).toBe(
      '<div class="doc-search-bar"><input type="text" class="doc-search-input" placeholder="Find in document..." value="abc"/>'
      + '<select class="doc-search-mode" title="Search mode"><option value="raw" selected="">Raw</option><option value="wildcard">Wildcard</option><option value="regex">Regex</option><option value="similar">Similar</option></select>'
      + '<button class="doc-search-case" title="Case sensitive">Aa</button>'
      + '<span class="doc-search-count">2 / 4</span>'
      + '<button class="doc-search-nav" title="Previous (Shift+Enter)">▲</button><button class="doc-search-nav" title="Next (Enter)">▼</button>'
      + '<button class="doc-search-close" title="Close (Esc)">×</button></div>',
    );
  });

  it('case sensitive marks the button active; no matches disables the nav buttons', () => {
    const html = bar({ searchQuery: 'abc', caseSensitive: true, searchMode: 'regex' });
    expect(html).toContain('<button class="doc-search-case active" title="Case sensitive">Aa</button>');
    expect(html).toContain('<option value="regex" selected="">Regex</option>');
    expect(html).toContain('<span class="doc-search-count">No matches</span>');
    expect(html).toContain('<button class="doc-search-nav" disabled="" title="Previous (Shift+Enter)">▲</button><button class="doc-search-nav" disabled="" title="Next (Enter)">▼</button>');
  });

  it('the status text in a text mode: empty under 2 characters', () => {
    expect(bar({ searchQuery: 'a', matchCount: 3 })).toContain('<span class="doc-search-count"></span>');
    expect(bar({ searchQuery: 'ab', matchCount: 3, currentMatch: 2 })).toContain('<span class="doc-search-count">3 / 3</span>');
  });

  it('in similar mode: the semantic placeholder, no case button, and its own status text', () => {
    const loading = bar({ searchMode: 'similar', searchQuery: 'abcd', similarLoading: true, matchCount: 2 });
    expect(loading).toContain('placeholder="Semantic search..."');
    expect(loading).not.toContain('doc-search-case');
    expect(loading).toContain('<span class="doc-search-count">Searching...</span>');
    expect(bar({ searchMode: 'similar', searchQuery: 'abcd', matchCount: 5, currentMatch: 0 })).toContain('<span class="doc-search-count">1 / 5</span>');
    expect(bar({ searchMode: 'similar', searchQuery: 'abc' })).toContain('<span class="doc-search-count">No matches</span>');
    expect(bar({ searchMode: 'similar', searchQuery: 'ab' })).toContain('<span class="doc-search-count"></span>');
  });
});

describe('DocumentPane: the context menu and the similar chips', () => {
  it('a context menu renders at its position with Copy', () => {
    setDoc({});
    expect(render({ ctxMenu: { x: 12, y: 34, text: 't' } })).toContain('<div class="doc-context-menu" style="top:34px;left:12px"><button class="doc-context-menu-item">Copy</button></div></div>');
  });

  it('in similar mode, one chip per section with its score, the current one active, titled with the first 80 characters', () => {
    setDoc({});
    const long = 'L'.repeat(100);
    const html = render({ searchMode: 'similar', currentMatch: 1, similarSections: [{ index: 0, text: 'first', score: 0.914, el: null }, { index: 1, text: long, score: 0.5, el: null }] });
    expect(html).toContain(`<div class="similar-results-bar"><button class="similar-result-chip" title="first">91%</button><button class="similar-result-chip active" title="${'L'.repeat(80)}">50%</button></div>`);
  });

  it('no chips outside similar mode, or with no sections', () => {
    setDoc({});
    expect(render({ searchMode: 'raw', similarSections: [{ index: 0, text: 'x', score: 0.9, el: null }] })).not.toContain('similar-results-bar');
    expect(render({ searchMode: 'similar', similarSections: [] })).not.toContain('similar-results-bar');
  });
});
