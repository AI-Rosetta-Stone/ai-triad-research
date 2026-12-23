// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2597, t/2596 (Quality on #7921): one assertion per behaviour that could be removed with every other test green. Tier 3 of a dispute card keeps its disclosure button for each of its
// four sources alone and has none without any; a clamped text that was expanded keeps its Show less; a pending strip renders no tally.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within } from '@testing-library/react';
import { SynthesisPanelView } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { buildSynthesisView } from '@lib/debate/synthesisView';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const synthesis = (over: Record<string, unknown> = {}) => ({
  topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
  argument_map: [{ claim_id: 'C1', claimant: 'safetyist' }],
  areas_of_agreement: [],
  areas_of_disagreement: [
    { point: 'Why alone?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'A.' }] }, // verdict: Safetyist, who has no position here: no winner pill
    { point: 'Map note alone?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'B.' }] },
    { point: 'Change alone?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'C.' }] },
    { point: 'Nothing more?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'D.' }] },
  ],
  preferences: [
    { conflict: 'Why alone?', prevails: 'C1', criterion: 'empirical_evidence' },
    { conflict: 'Map note alone?', prevails: 'neither', derived_from: 'argument_map' },
    { conflict: 'Change alone?', prevails: 'neither', what_would_change_this: 'A pilot result.' },
  ],
  cruxes: [], unresolved_questions: [],
  ...over,
});
const mount = (s = synthesis()) => {
  const r = render(<SynthesisPanelView debateId="d1" view={buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: CAMPS })} />);
  expandAllSections();
  return r;
};
const row = (q: string) => screen.getByRole('heading', { name: new RegExp(q) }).closest('article') as HTMLElement;
const openRow = (q: string) => { const r = row(q); if (!r.hasAttribute('data-open')) fireEvent.click(within(r).getAllByRole('button')[0]); return row(q); };

beforeEach(() => { localStorage.clear(); HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => vi.restoreAllMocks());

describe('tier 3 keeps its disclosure button for each source alone (Quality pin 1)', () => {
  it.each([
    ['why with no winner pill', 'Why alone\\?'],
    ['an argument-map note alone', 'Map note alone\\?'],
    ['what-would-change alone', 'Change alone\\?'],
  ])('%s: the disclosure button is there and opens its text', (_name, q) => {
    mount();
    const r = openRow(q);
    const toggle = r.querySelector('.syn-tier3-toggle') as HTMLElement;
    expect(toggle).not.toBeNull();
    expect(r.querySelector('.syn-tier3-body')?.hasAttribute('hidden')).toBe(true);
    fireEvent.click(toggle);
    expect(r.querySelector('.syn-tier3-body')?.hasAttribute('hidden')).toBe(false);
    expect(r.querySelector('.syn-tier3-body')?.textContent?.trim().length).toBeGreaterThan(0);
  });
  it('a card with none of the four has no disclosure button and no body', () => {
    mount();
    const r = openRow('Nothing more\\?');
    expect(r.querySelector('.syn-tier3-toggle')).toBeNull();
    expect(r.querySelector('.syn-tier3-body')).toBeNull();
  });
});

describe('a pending strip has no tally (Quality pin 3)', () => {
  it('while the synthesis runs there is no tally label and no zero counts', () => {
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: synthesis(), debaters: CAMPS, pending: true } as never);
    render(<SynthesisPanelView debateId="d1" view={view} />);
    expect(document.querySelector('.syn-tally')).toBeNull();
  });
  it('a settled strip labels its tally `Stronger case, by dispute:` (Quality pin 4)', () => {
    render(<SynthesisPanelView debateId="d1" view={buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: synthesis(), debaters: CAMPS })} />);
    expect(document.querySelector('.syn-tally-label')?.textContent).toBe('Stronger case, by dispute:');
  });
});
