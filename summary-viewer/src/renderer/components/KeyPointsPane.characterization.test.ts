// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3256: characterization of KeyPointsPane's document view as it is on main, written BEFORE its refactor. Rendered on the server
// renderer (no DOM; effects do not run), with stand-ins:
// - the store is a plain state object read through the component's selectors;
// - useState is replaced by slots numbered in call order, so a value set by a click is there at the next render (the pane's own come
//   first: 1 viewMode, 3 expandedDocs, 4 expandedFragments; a candidate list's open flag comes after them). A refactor must keep the
//   pane's hooks in this order (React requires it anyway);
// - the JSX runtime records every element, so a test can call the handler of the element it names.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface El { type: unknown; props: Record<string, unknown>; key: unknown }
const h = vi.hoisted(() => {
  const els: El[] = [];
  const record = (jsx: (...a: unknown[]) => unknown) => (type: unknown, props: Record<string, unknown>, key: unknown, ...rest: unknown[]) => {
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

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { TopicProvider } from '../topic/TopicProvider';
import KeyPointsPane from './KeyPointsPane';

const LOW = 'Low retrieval confidence — verify this mapping';
const selectKeyPoint = vi.fn();

function render(): string {
  h.n = 0;
  h.els.length = 0;
  return renderToStaticMarkup(createElement(TopicProvider, { topic: BUILTIN_AI_CONTEXT }, createElement(KeyPointsPane)));
}
const event = () => ({ stopPropagation: vi.fn(), preventDefault: vi.fn(), clientX: 11, clientY: 22 });
const byClass = (cls: string): El[] => h.els.filter((e) => typeof e.type === 'string' && String(e.props.className ?? '').split(' ').includes(cls));
/** Calls a handler of the nth element with that class, as rendered last, and returns the event. */
function fire(cls: string, nth = 0, handler = 'onClick') {
  const e = event();
  (byClass(cls)[nth].props[handler] as (x: unknown) => void)(e);
  return e;
}
/** The markup of each key point card, in order. */
const cards = (html: string): string[] => html.split('<div class="key-point-card').slice(1);

const CANDIDATES = [{ id: 'saf-beliefs-002', label: 'Own label', score: 0.51 }, { id: 'zzz-1', label: 'Not in taxonomy', score: 0.4 }];
const kp = (over: Record<string, unknown> = {}) => ({ taxonomy_node_id: null, category: 'Beliefs', point: 'A point', excerpt_context: 'Intro', stance: 'aligned', ...over });

/** Shows one document's key points in the document view, everything expanded. */
function show(pov_summaries: Record<string, unknown>, docId = 'doc-1'): string {
  h.state = { ...h.state, selectedSourceIds: new Set([docId]), summaries: { [docId]: { pov_summaries } } };
  const contexts = Object.values(pov_summaries).flatMap((p) => ((p as { key_points?: { excerpt_context?: string }[] }).key_points ?? []).map((k) => k.excerpt_context || '(no context)'));
  h.slots.set(3, new Set([docId]));
  h.slots.set(4, new Set(contexts.map((c) => `${docId}::${c}`)));
  return render();
}
const one = (over: Record<string, unknown> = {}): string => cards(show({ safetyist: { key_points: [kp(over)] } }))[0];

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => 'document', setItem: vi.fn() });
  selectKeyPoint.mockReset();
  h.slots = new Map();
  h.state = {
    selectedSourceIds: new Set(), summaries: {}, sources: [{ id: 'doc-1', title: 'The Title' }], selectedKeyPoint: null, selectKeyPoint,
    selectDocumentSearch: vi.fn(), enrichment: new Map(), aiModel: 'm',
    taxonomy: {
      'saf-beliefs-001': { id: 'saf-beliefs-001', category: 'Beliefs', label: 'Full node', description: 'Its description', graph_attributes: { epistemic_type: 'predictive', emotional_register: 'urgent, measured', audience: 'policymakers, public', rhetorical_strategy: 'cautionary, pragmatic' } },
      'saf-beliefs-002': { id: 'saf-beliefs-002', category: 'Beliefs', label: 'Bare node', description: '' },
    },
  };
});

describe('KeyPointsPane, document view: the accordions', () => {
  const two = { safetyist: { key_points: [kp({ point: 'P1' }), kp({ point: 'P2', excerpt_context: 'Body' })] }, skeptic: { key_points: [kp({ point: 'P3' })] } };

  it('renders a document, its fragments in order of appearance, and their cards', () => {
    const html = show(two);
    expect(html).toMatchSnapshot();
    expect(h.els.map((e) => String(e.key)).filter((k) => /^doc-1-\w+-\d+$/.test(k))).toEqual(['doc-1-safetyist-0', 'doc-1-skeptic-0', 'doc-1-safetyist-1']);
    expect(byClass('doc-accordion')[0].key).toBe('doc-1');
    expect(byClass('fragment-accordion').map((e) => e.key)).toEqual(['doc-1::Intro', 'doc-1::Body']);
  });

  it('counts the points and the fragments of the document and of each fragment', () => {
    const html = show(two);
    expect(html).toContain('<span class="pov-accordion-count">3 pts / 2 fragments</span>');
    expect(html).toContain('<span class="fragment-accordion-label">Intro</span><span class="pov-accordion-count">2</span>');
    expect(html).toContain('<span class="fragment-accordion-label">Body</span><span class="pov-accordion-count">1</span>');
  });

  it('collapses and expands one fragment', () => {
    show(two);
    fire('fragment-accordion-header', 0);
    let html = render();
    expect(cards(html)).toHaveLength(1);
    expect(html).toContain('<span class="pov-accordion-arrow">▶</span><span class="fragment-accordion-label">Intro</span>');
    expect(html).toContain('<span class="pov-accordion-arrow">▼</span><span class="fragment-accordion-label">Body</span>');
    fire('fragment-accordion-header', 0);
    html = render();
    expect(cards(html)).toHaveLength(3);
  });

  it('collapses and expands the document', () => {
    show(two);
    fire('doc-accordion-header');
    const html = render();
    expect(html).toContain('<span class="pov-accordion-arrow">▶</span><span class="pov-accordion-label doc-accordion-label">The Title</span>');
    expect(html).not.toContain('pov-accordion-body');
    fire('doc-accordion-header');
    expect(cards(render())).toHaveLength(3);
  });

  it('shows no document in the camp view, or with nothing selected', () => {
    show(two);
    h.slots.set(1, 'pov');
    expect(render()).not.toContain('doc-accordion');
    h.slots.set(1, 'document');
    h.state = { ...h.state, selectedSourceIds: new Set() };
    expect(render()).not.toContain('doc-accordion');
  });
});

describe('KeyPointsPane, document view: a card', () => {
  it('without a node or candidates has no chip', () => {
    expect(one()).toMatchSnapshot();
    expect(one()).not.toContain('kp-taxonomy');
  });

  it('names the camp, the stance and the node', () => {
    const c = one({ taxonomy_node_id: 'saf-beliefs-001', stance: 'strongly_opposed' });
    expect(c).toContain('>Safetyist</span><span class="kp-stance-value kp-stance--strongly_opposed">Strongly Opposed</span><span class="kp-node-label" title="saf-beliefs-001">Full node</span>');
    expect(one({ stance: 'odd_stance' })).toContain('kp-stance--odd_stance">odd_stance</span>');
  });

  it('with a full node offers its description and attributes, both closed', () => {
    const c = one({ taxonomy_node_id: 'saf-beliefs-001' });
    expect(c).toMatchSnapshot();
    expect(c).toContain('title="Show description">▾ desc');
    expect(c).toContain('title="Show graph attributes">▾ attrs');
    expect(c).not.toContain('Its description');
    expect(c).not.toContain('ga-sv-grid');
  });

  it('with a bare node offers neither', () => {
    const c = one({ taxonomy_node_id: 'saf-beliefs-002' });
    expect(c).toContain('<span class="kp-taxonomy-label">Bare node</span>');
    expect(c).not.toContain('kp-desc-toggle');
  });

  it('with an id the taxonomy lacks says so', () => {
    const c = one({ taxonomy_node_id: 'saf-beliefs-999' });
    expect(c).toContain('<div class="kp-taxonomy"><span class="kp-taxonomy-id">saf-beliefs-999</span><span class="kp-taxonomy-label kp-taxonomy-unknown">Unknown node</span></div>');
    expect(c).not.toContain('kp-node-label');
  });

  it('opens and closes the description of that card only, without selecting the card', () => {
    show({ safetyist: { key_points: [kp({ taxonomy_node_id: 'saf-beliefs-001' }), kp({ taxonomy_node_id: 'saf-beliefs-001' })] } });
    const e = fire('kp-desc-toggle', 0);
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
    const [a, b] = cards(render());
    expect(a).toContain('title="Hide description">▴ desc');
    expect(a).toContain('<div class="kp-taxonomy-desc">Its description</div>');
    expect(a).toContain('▾ attrs');
    expect(b).not.toContain('Its description');
    fire('kp-desc-toggle', 0);
    expect(cards(render())[0]).not.toContain('Its description');
    expect(h.slots.get(8)).toEqual(new Set());
  });

  it('opens the attributes of that card only; only strategy and audience are split at commas', () => {
    show({ safetyist: { key_points: [kp({ taxonomy_node_id: 'saf-beliefs-001' }), kp({ taxonomy_node_id: 'saf-beliefs-001' })] } });
    const e = fire('kp-desc-toggle', 1);
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
    expect(h.slots.get(9)).toEqual(new Set(['doc-doc-1-safetyist-0']));
    const [a, b] = cards(render());
    expect(a).toContain('title="Hide graph attributes">▴ attrs');
    expect(a).toContain('▾ desc');
    expect(a.slice(a.indexOf('ga-sv-grid'))).toMatchSnapshot();
    for (const badge of ['urgent, measured', 'policymakers', 'public', 'cautionary', 'pragmatic']) expect(a).toContain(`>${badge}</span>`);
    expect(b).not.toContain('ga-sv-grid');
  });

  it('is marked selected only when document, camp and index all match', () => {
    const view = { safetyist: { key_points: [kp(), kp()] }, skeptic: { key_points: [kp(), kp()] } };
    const selected = (sel: unknown) => { h.state = { ...h.state, selectedKeyPoint: sel }; return cards(show(view)).map((c) => c.startsWith(' selected"')); };
    expect(selected({ docId: 'doc-1', pov: 'safetyist', index: 1 })).toEqual([false, true, false, false]);
    expect(selected({ docId: 'doc-2', pov: 'safetyist', index: 1 })).toEqual([false, false, false, false]);
    expect(selected(null)).toEqual([false, false, false, false]);
  });

  it('selects its key point on a click', () => {
    show({ skeptic: { key_points: [kp(), kp()] } });
    fire('key-point-card', 1);
    expect(selectKeyPoint.mock.calls).toEqual([['doc-1', 'skeptic', 1]]);
  });

  it('opens the context menu for the node it was mapped to, and none without a node', () => {
    show({ safetyist: { key_points: [kp({ taxonomy_node_id: 'saf-beliefs-001' }), kp()] } });
    expect(fire('key-point-card', 1, 'onContextMenu').preventDefault).not.toHaveBeenCalled();
    expect(h.slots.get(11)).toBeNull();
    expect(fire('key-point-card', 0, 'onContextMenu').preventDefault).toHaveBeenCalledTimes(1);
    expect(h.slots.get(11)).toEqual({ x: 11, y: 22, nodeId: 'saf-beliefs-001' });
  });
});

describe('KeyPointsPane, document view: an uncertain mapping', () => {
  it('without a node but with candidates is Unassigned and warns', () => {
    const c = one({ taxonomy_node_candidates: CANDIDATES, retrieval_confidence: 0.42 });
    expect(c).toContain(`<div class="kp-taxonomy kp-chip-warning"><span class="kp-unassigned-chip" title="${LOW}">Unassigned</span><span class="kp-confidence-badge" title="${LOW}">42%</span>`);
    expect(c).not.toContain('Unknown node');
  });

  it('an empty candidate list is no candidate', () => {
    expect(one({ taxonomy_node_candidates: [] })).not.toContain('kp-taxonomy');
  });

  it('low confidence warns on a mapped node, with the veto reason when there is one', () => {
    const low = { taxonomy_node_id: 'saf-beliefs-002', retrieval_low_confidence: true, retrieval_confidence: 0.3 };
    expect(one(low)).toContain(`<div class="kp-taxonomy kp-chip-warning"><span class="kp-taxonomy-id">`);
    expect(one(low)).toContain(`title="${LOW}">30%`);
    expect(one({ ...low, veto_reason: 'Vetoed' })).toContain('title="Vetoed">30%');
    expect(one(low)).not.toContain('Unassigned');
  });

  it('a confident mapping with candidates does not warn', () => {
    const c = one({ taxonomy_node_id: 'saf-beliefs-002', taxonomy_node_candidates: CANDIDATES, retrieval_confidence: 0.9 });
    expect(c).toContain('<div class="kp-taxonomy"><span class="kp-taxonomy-id">');
    expect(c).toContain('<span class="kp-confidence-badge">90%</span>');
  });

  it('choosing a candidate maps that card to it and clears the warning', () => {
    show({ safetyist: { key_points: [kp({ taxonomy_node_candidates: CANDIDATES }), kp({ taxonomy_node_candidates: CANDIDATES })] } });
    fire('kp-candidates-toggle', 0);
    const open = cards(render());
    expect(open[0]).toContain('<span class="kp-candidate-label">Bare node</span>');
    expect(open[0]).toContain('<span class="kp-candidate-label">Not in taxonomy</span>');
    fire('kp-candidate-btn', 0);
    expect(h.slots.get(10)).toEqual(new Map([['doc-1-safetyist-0', 'saf-beliefs-002']]));
    const [a, b] = cards(render());
    expect(a).toContain('<div class="kp-taxonomy"><span class="kp-taxonomy-id">saf-beliefs-002</span><span class="kp-taxonomy-label">Bare node</span>');
    expect(a).toContain('<span class="kp-node-label" title="saf-beliefs-002">Bare node</span>');
    expect(b).toContain('Unassigned');
  });
});

describe('KeyPointsPane, t/3387: intellectual_lineage in both stored forms', () => {
  it('renders an object entry by its name and a string entry as-is, in the attrs block', () => {
    h.state = {
      ...h.state,
      taxonomy: {
        'saf-beliefs-003': {
          id: 'saf-beliefs-003', category: 'Beliefs', label: 'Lineage node', description: '',
          graph_attributes: { intellectual_lineage: [{ name: 'Object lineage', description: 'Its description' }, 'String lineage', { description: 'Nameless description' }] },
        },
      },
    };
    const c = one({ taxonomy_node_id: 'saf-beliefs-003' });
    expect(c).not.toContain('ga-sv-grid');
    fire('kp-desc-toggle', 0); // the attrs button; the desc button is absent (no description)
    const html = render();
    expect(html).toContain('Object lineage');
    expect(html).toContain('String lineage');
    expect(html).not.toContain('Its description');
    // The nameless object entry drops out entirely (as TaxonomyRefDetail's LineageSection filters it).
    expect(html.split('<li>').length - 1).toBe(2);
  });
});

describe('KeyPointsPane: a suggested_pov of "none" is no camp chosen (t/3942)', () => {
  const addSpy = vi.fn();
  const NONE_CONCEPT = { concept: 'Weird thing', suggested_pov: 'none', suggested_label: 'Weird thing', suggested_description: 'A description', suggested_category: 'Beliefs', reason: 'No camp fits' };

  beforeEach(() => {
    addSpy.mockReset();
    addSpy.mockResolvedValue({ success: false, error: 'nope' });
    h.state = { ...h.state, addToTaxonomyIn: addSpy };
  });

  const showUnmapped = (concepts: Record<string, unknown>[]): string => {
    h.state = { ...h.state, selectedSourceIds: new Set(['doc-1']), summaries: { 'doc-1': { unmapped_concepts: concepts } } };
    h.slots.set(3, new Set(['doc-1']));
    return render();
  };

  it('draws no camp chip at all for a none camp, as it does for a missing one', () => {
    const html = showUnmapped([NONE_CONCEPT]);
    expect(html).not.toContain('<span class="unmapped-pov">');
    expect(html).not.toContain('unmapped-pov">none');
  });

  it('says a camp is needed instead of adding a no-camp concept', async () => {
    showUnmapped([NONE_CONCEPT]);
    fire('unmapped-menu-btn');
    render();
    fire('unmapped-popup-item', 0);
    await Promise.resolve();
    expect(addSpy).not.toHaveBeenCalled();
    expect(render()).toContain('A camp is needed to add this concept to the taxonomy.');
  });
});

describe('KeyPointsPane: fidelity checker marks (t/3961)', () => {
  const NOTE = 'A check found that the paper does not support these sentences.';
  const REMOVED_SENTENCE = {
    id: 'r1',
    camp: 'safetyist',
    original_index: 0,
    action: 'sentence',
    sentences: [{ n: 4, text: 'The removed sentence.', mark: 'goes_further', passage: 'The paper passage.', words: 'unsupported words' }],
  };
  const REMOVED_POINT = {
    id: 'r2',
    camp: 'skeptic',
    original_index: 2,
    action: 'point',
    sentences: [
      { n: 1, text: 'The removed point sentence.', mark: 'not_in_document', passage: 'The point passage.', words: 'point words' },
      { n: 4, text: 'The unflagged sentence.' },
    ],
    key_point: { taxonomy_node_id: null, category: 'Beliefs', point: 'The whole removed point.', excerpt_context: 'Intro', stance: 'aligned' },
  };
  const FIDELITY = {
    note: NOTE,
    status: 'checked',
    model: 'gemini-3.8-flash',
    sentences: 4,
    not_checked: 0,
    removed: [REMOVED_SENTENCE, REMOVED_POINT],
  };

  const showWith = (fidelity: unknown, kps: Record<string, unknown>[]): string => {
    h.state = {
      ...h.state,
      selectedSourceIds: new Set(['doc-1']),
      summaries: { 'doc-1': { pov_summaries: { safetyist: { key_points: kps } }, fidelity } },
    };
    h.slots.set(3, new Set(['doc-1']));
    h.slots.set(4, new Set(['doc-1::Intro']));
    return render();
  };

  it('marks a shortened key point and reveals the removed sentence with the checker reason', () => {
    const html = showWith(FIDELITY, [{ ...kp(), shortened: 'r1' }]);
    expect(html).toContain('Shortened: show what was removed');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('The removed sentence.');
    expect(html).not.toContain(NOTE);
    const ev = fire('kp-shortened-mark');
    expect(ev.stopPropagation).toHaveBeenCalled();
    const open = render();
    expect(open).toContain('Hide removed text');
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('Removed from this key point');
    expect(open).toContain('The removed sentence.');
    expect(open).toContain('Says more than the paper does.');
    expect(open).toContain('Words the paper does not support: unsupported words');
    expect(open).toContain('Closest passage in the paper: The paper passage.');
    expect(open).toContain(NOTE);
  });

  it('lists the key points removed whole, with camp, original text and only the flagged sentences', () => {
    const html = showWith(FIDELITY, [kp()]);
    expect(html).toContain('The Title: 1 key point removed. The paper does not support its first sentence.');
    expect(html).not.toContain('Camp: skeptic');
    fire('kp-fidelity-link');
    const open = render();
    expect(open).toContain('Key points removed whole');
    expect(open).toContain('Shown for review only. Do not cite.');
    expect(open).not.toContain(NOTE);
    expect(open).toContain('Camp: skeptic');
    expect(open).toContain('The key point as it was:');
    expect(open).toContain('The whole removed point.');
    expect(open.split('Flagged by the check:')).toHaveLength(2);
    expect(open).toContain('The removed point sentence.');
    expect(open).toContain('Not in the paper.');
    expect(open).toContain('Words the paper does not support: point words');
    expect(open).toContain('Closest passage in the paper: The point passage.');
    expect(open).not.toContain('The unflagged sentence.');
  });

  it('marks a shortened key point in the viewpoint view too', () => {
    h.state = {
      ...h.state,
      selectedSourceIds: new Set(['doc-1']),
      summaries: { 'doc-1': { pov_summaries: { safetyist: { key_points: [{ ...kp(), shortened: 'r1' }, kp()] } }, fidelity: FIDELITY } },
    };
    h.slots.set(1, 'pov');
    const html = render();
    expect(html).toContain('Shortened: show what was removed');
    fire('kp-shortened-mark');
    const open = render();
    expect(open).toContain('Hide removed text');
    expect(open).toContain('The removed sentence.');
  });

  it('shows no not-checked line for a summary the check ran fully on, and no notice for an unselected summary', () => {
    const checked = showWith(FIDELITY, [kp()]);
    expect(checked).not.toContain('not checked against the paper');
    expect(checked).not.toContain('not fully checked against');
    h.state = { ...h.state, selectedSourceIds: new Set() };
    const unselected = render();
    expect(unselected).not.toContain('kp-fidelity-notice');
    expect(unselected).not.toContain('Key points removed whole');
  });

  it('says so in plain words when a summary was not fully checked, and never appends the note', () => {
    const partial = showWith({ ...FIDELITY, status: 'partial', not_checked: 2, sentences: 5 }, [kp()]);
    expect(partial).toContain('The Title: not fully checked against the paper. 2 of 5 sentences were not checked.');
    expect(partial).not.toContain(NOTE);
    const notRun = showWith({ ...FIDELITY, status: 'not_run', not_checked: 4, sentences: 4 }, [kp()]);
    expect(notRun).toContain('The Title: not checked against the paper.');
  });

  it('renders nothing extra when the summary has no fidelity block', () => {
    const html = showWith(undefined, [kp(), { ...kp(), shortened: 'r1' }]);
    expect(html).not.toContain('kp-shortened-mark');
    expect(html).not.toContain('kp-fidelity-notice');
  });

  it('drops the mark when the shortened id names no removed entry', () => {
    const html = showWith(FIDELITY, [{ ...kp(), shortened: 'r9' }]);
    expect(html).not.toContain('kp-shortened-mark');
  });
});
