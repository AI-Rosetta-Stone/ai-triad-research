// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2334 (Design t/2334#5, Comp-Linguist t/2334#3): `Sources cited (N)` on an empirical crux: crux -> dispute -> the statements that state it -> the documents they cite.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import type { TranscriptEntry } from '@lib/debate/types';

vi.mock('@bridge', async (orig) => {
  const actual = await orig<typeof import('@bridge')>();
  return { ...actual, api: { ...actual.api, getSourceCard: vi.fn(() => Promise.resolve({ available: false })), openExternal: vi.fn(), clipboardWriteText: vi.fn(() => Promise.resolve()) } };
});

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { useDebateStore } from '../../hooks/useDebateStore';
import { SynthesisPanelView } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { researchPlansOf } from './researchPlan';
import { CRUX_SOURCES_LABEL, CRUX_SOURCES_LIMIT, PublicLine } from './CruxSources';
import { disputeEntryIds } from './disputeEntries';
import { sourcesOfEntries } from './debateSources';
import { resetSourceCardCache } from './SourceCardDetails';

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const TITLES = ['Alpha Study of Audits', 'Beta Report on Retention', 'Gamma Review of Logs', 'Delta Survey of Firms', 'Epsilon Index of Risk', 'Zeta Brief on Courts', 'Eta Memo on Regulators'];

function evidenceStage(titles: string[]) {
  const raw = ['=== E ==='];
  titles.forEach((t, i) => { raw.push(`  [${i + 1}] "c${i}"`, `      — "${t}" (202${i % 6})`); });
  return { stage: 'evidence', raw_response: raw.join('\n'), work_product: { facts: titles.map((_, i) => ({ doc_id: `doc${i}` })), keyPoints: [] } };
}
const entry = (id: string, speaker: string, content: string, type = 'statement') => ({ id, speaker, content, type, timestamp: 't' }) as TranscriptEntry;

/** A debate whose statements e1 (skeptic) and e2 (safetyist) state dispute d1 and cite `titles[cites]`; e3 (accelerationist) is outside it. */
function debateOf(opts: { titles?: string[]; e1?: number[]; e2?: number[]; e3?: number[]; audience?: string; cards?: { entry: string; verdict: string }[] } = {}) {
  const titles = opts.titles ?? TITLES.slice(0, 2);
  const cite = (ix: number[] = []) => ix.map(i => `'${titles[i]}'`).join(' and ');
  const stage = evidenceStage(titles);
  const nodes = (opts.cards ?? []).map((c, i) => ({ id: `an${i}`, source_entry_id: c.entry }));
  return {
    id: 'deb1', audience: opts.audience ?? 'policymakers',
    transcript: [
      entry('e1', 'skeptic', `As ${cite(opts.e1 ?? [0])} shows`),
      entry('e2', 'safetyist', `Also ${cite(opts.e2 ?? [1])} shows`),
      entry('e3', 'accelerationist', `Elsewhere ${cite(opts.e3 ?? [])}`),
      ...(opts.cards ?? []).map((c, i) => entry(`fc${i}`, 'moderator', 'check', 'fact-check')).map((e, i) => ({ ...e, metadata: { fact_check: { verdict: (opts.cards ?? [])[i].verdict, target_an_id: `an${i}` } } }) as TranscriptEntry),
    ],
    diagnostics: { entries: { e1: { stage_diagnostics: [stage] }, e2: { stage_diagnostics: [stage] }, e3: { stage_diagnostics: [stage] } } },
    argument_network: { nodes },
  };
}

function synthesisOf(cruxes: Record<string, unknown>[]) {
  return {
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'L.', what_would_resolve_it: 'D.' }, argument_map: [], areas_of_agreement: [],
    areas_of_disagreement: [{ id: 'd1', point: 'Does retention work?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'No.' }, { pover: 'safetyist', stance: 'Yes.' }] }],
    preferences: [], cruxes, unresolved_questions: [],
  };
}
const crux = (over: Record<string, unknown> = {}) => ({ question: 'Does it work?', type: 'EMPIRICAL', disagreement_id: 'd1', if_yes: 'The safetyist gains.', if_no: 'The skeptic gains.', resolution_status: 'active', ...over });

/** The panel for `cruxes`, with the dispute's two positions linked to e1 and e2 (the statements that state it). */
function mount(cruxes: Record<string, unknown>[], debate: ReturnType<typeof debateOf>) {
  const s = synthesisOf(cruxes);
  const built = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: CAMPS });
  const ids = ['e1', 'e2'];
  const view = { ...built, disputes: built.disputes.map(d => ({ ...d, positions: d.positions.map((p, i) => ({ ...p, sourceEntryId: ids[i] })) })) };
  useDebateStore.setState({ activeDebate: debate as never });
  const rendered = renderWithTopic(<SynthesisPanelView debateId="deb1" view={view} plans={researchPlansOf(s, view.cruxes.length, BUILTIN_AI_CONTEXT)} />); expandAllSections(); return rendered;
}
const toggle = (n: number | RegExp = /^Sources cited \(/) => screen.getByRole('button', { name: n });

beforeEach(() => { resetSourceCardCache(); useDebateStore.setState({ activeDebate: null as never }); });

describe('Sources cited (N) on a crux (t/2334)', () => {
  it('an empirical crux whose dispute statements cite documents has the button with the count, collapsed, and no block', () => {
    mount([crux()], debateOf());
    expect(toggle(/^Sources cited \(2\)/).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('region', { name: CRUX_SOURCES_LABEL })).toBeNull();
  });

  it('opening it shows the limit sentence first, then each document with the camps that cited it in those statements', () => {
    mount([crux()], debateOf());
    fireEvent.click(toggle());
    const region = screen.getByRole('region', { name: CRUX_SOURCES_LABEL });
    expect(region.firstElementChild?.textContent).toBe(CRUX_SOURCES_LIMIT);
    const rows = [...region.querySelectorAll('.dsp-row')];
    expect(rows.map(r => r.querySelector('.dsp-row-title')?.textContent)).toEqual([TITLES[0], TITLES[1]]);
    expect(within(rows[0] as HTMLElement).getByText('Skeptic')).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText('Safetyist')).toBeTruthy();
    expect(toggle(/^Sources cited \(2\)/).getAttribute('aria-controls')).toBe(region.id);
  });

  it('a statement outside the dispute does not add its camp or its documents', () => {
    mount([crux()], debateOf({ e3: [0, 1] }));
    fireEvent.click(toggle());
    const region = screen.getByRole('region', { name: CRUX_SOURCES_LABEL });
    expect(within(region).queryByText('Accelerationist')).toBeNull();
    expect(region.querySelectorAll('.dsp-row')).toHaveLength(2);
  });

  it('both camps are shown when both cite the same document', () => {
    mount([crux()], debateOf({ e1: [0], e2: [0] }));
    expect(toggle(/^Sources cited \(1\)/)).toBeTruthy();
    fireEvent.click(toggle());
    const row = screen.getByRole('region', { name: CRUX_SOURCES_LABEL }).querySelector('.dsp-row') as HTMLElement;
    expect(within(row).getByText('Skeptic')).toBeTruthy();
    expect(within(row).getByText('Safetyist')).toBeTruthy();
  });

  it('order is first citation, not the number of citing statements', () => {
    mount([crux()], debateOf({ titles: TITLES.slice(0, 2), e1: [0], e2: [1, 1] }));
    fireEvent.click(toggle());
    const titles = [...screen.getByRole('region', { name: CRUX_SOURCES_LABEL }).querySelectorAll('.dsp-row-title')].map(t => t.textContent);
    expect(titles).toEqual([TITLES[0], TITLES[1]]);
  });

  it('a values crux, a crux with no dispute link, and a dispute whose statements cite nothing have no button', () => {
    mount([crux({ type: 'VALUES' }), crux({ question: 'Unlinked?', disagreement_id: undefined })], debateOf());
    expect(screen.queryByRole('button', { name: /^Sources cited \(/ })).toBeNull();
    const none = debateOf({ e1: [], e2: [] });
    mount([crux()], none);
    expect(screen.queryByRole('button', { name: /^Sources cited \(/ })).toBeNull();
  });

  it('shows the first 5 documents, then Show all N, then Show fewer', () => {
    mount([crux()], debateOf({ titles: TITLES, e1: [0, 1, 2, 3], e2: [4, 5, 6] }));
    fireEvent.click(toggle());
    const region = screen.getByRole('region', { name: CRUX_SOURCES_LABEL });
    expect(region.querySelectorAll('.dsp-row')).toHaveLength(5);
    fireEvent.click(within(region).getByRole('button', { name: 'Show all 7' }));
    expect(region.querySelectorAll('.dsp-row')).toHaveLength(7);
    fireEvent.click(within(region).getByRole('button', { name: 'Show fewer' }));
    expect(region.querySelectorAll('.dsp-row')).toHaveLength(5);
  });

  it('a fact-check shows as the check of the statement that cites the document, from statements in the dispute only', () => {
    mount([crux()], debateOf({ e3: [0], cards: [{ entry: 'e1', verdict: 'disputed' }, { entry: 'e3', verdict: 'false' }] }));
    fireEvent.click(toggle());
    const row = screen.getByRole('region', { name: CRUX_SOURCES_LABEL }).querySelector('.dsp-row') as HTMLElement;
    expect(within(row).getByText(/Fact-check on the statement citing it:/)).toBeTruthy();
    expect(row.querySelector('.dsp-verdict')?.getAttribute('data-verdict')).toBe('disputed');
    expect(row.textContent).not.toMatch(/worst of/);
  });

  it('general_public: one plain line per document under the same limit sentence, no camps, no verdict', () => {
    mount([crux()], debateOf({ audience: 'general_public', cards: [{ entry: 'e1', verdict: 'disputed' }] }));
    fireEvent.click(toggle());
    const region = screen.getByRole('region', { name: CRUX_SOURCES_LABEL });
    expect(region.firstElementChild?.textContent).toBe(CRUX_SOURCES_LIMIT);
    expect([...region.querySelectorAll('li')].map(l => l.textContent)).toEqual([`Source: ${TITLES[0]} (2020)`, `Source: ${TITLES[1]} (2021)`]);
    expect(within(region).getAllByRole('button', { name: /^Source: / })).toHaveLength(2); // each line is a button that opens the card
    expect(within(region).queryByText('Skeptic')).toBeNull();
    expect(region.querySelector('.dsp-verdict')).toBeNull();
  });

  it('general_public: a source line opens the same card as the Sources panel, with Search for it when no URL is stored', () => {
    mount([crux()], debateOf({ audience: 'general_public' }));
    fireEvent.click(toggle());
    const btn = screen.getByRole('button', { name: new RegExp('^Source: ' + TITLES[0]) });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const card = document.getElementById(btn.getAttribute('aria-controls') as string) as HTMLElement;
    expect(within(card).getByText(TITLES[0])).toBeTruthy();
    expect(within(card).getByRole('button', { name: /Search for it/ })).toBeTruthy();
  });

  it('general_public: a source with no recorded title stays plain text and records one WARN', () => {
    record.mockClear();
    const source = { doc: { docId: 'doc-9', title: 'doc-9', titleSource: 'id', idLike: true, url: null, year: null }, camps: [], statements: 1, entryIds: ['e1'], verdict: null, verdictCards: 0 } as never;
    const { container } = render(<ul><PublicLine source={source} /></ul>);
    expect(container.querySelector('button')).toBeNull();
    expect(container.textContent).toBe('Source: doc-9');
    expect(record.mock.calls.filter(c => c[0].level === 'warn' && c[0].component === 'crux-sources')).toHaveLength(1);
  });

  it('the Research plan block and the sources block close each other', () => {
    mount([crux()], debateOf());
    // t/2586: the Next move cards now carry their own Research plan buttons, so the crux's is found inside the cruxes section.
    const cruxPlan = () => within(document.querySelector('[data-syn-section="cruxes"]') as HTMLElement).getByRole('button', { name: 'Research plan' });
    fireEvent.click(cruxPlan());
    expect(screen.getByText(/This plan quotes this debate/)).toBeTruthy();
    fireEvent.click(toggle());
    expect(screen.queryByText(/This plan quotes this debate/)).toBeNull();
    expect(screen.getByRole('region', { name: CRUX_SOURCES_LABEL })).toBeTruthy();
    fireEvent.click(cruxPlan());
    expect(screen.queryByRole('region', { name: CRUX_SOURCES_LABEL })).toBeNull();
    expect(screen.getByText(/This plan quotes this debate/)).toBeTruthy();
  });
});

describe('disputeEntryIds and sourcesOfEntries (t/2334)', () => {
  it('disputeEntryIds lists the distinct statements of each dispute and leaves out a dispute with none', () => {
    const d = (n: string, ids: (string | undefined)[]) => ({ n, positions: ids.map(sourceEntryId => ({ camp: { id: 'x', label: 'x' }, stance: 's', sourceEntryId })) }) as never;
    const m = disputeEntryIds([d('D1', ['e1', 'e1', 'e2']), d('D2', [undefined])]);
    expect([...m.entries()]).toEqual([['D1', ['e1', 'e2']]]);
  });
  it('sourcesOfEntries is empty without a debate or without statements', () => {
    expect(sourcesOfEntries(null, ['e1'])).toEqual([]);
    expect(sourcesOfEntries(debateOf() as never, [])).toEqual([]);
  });
});
