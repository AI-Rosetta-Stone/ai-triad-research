// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/701 §8 (docs/ux/debate-statement-density.md): older turns collapse to their claim. In a
// debate with more than 3 turns, every turn except the 2 most recent starts collapsed to one
// row: caret, speaker, kind, claim. A hand-made choice wins, and nothing is saved with the
// debate. This replaces the flag-gated `collapsed · N words` chevron of t/2241: the caret is
// no longer behind DEBATE_CHAT_REDESIGN.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import userEvent from '@testing-library/user-event';

// ── Mocks ────────────────────────────────────────────────────

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: {} }));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

const debateState = {
  activeDebate: { id: 'd1', transcript: [] as TranscriptEntry[], speaker_models: {} },
  responseLength: 'detailed',
  setEntryDisplayTier: vi.fn(),
  askQuestion: vi.fn(),
  debateGenerating: null,
  diagnosticsEnabled: false,
  toggleDiagnostics: vi.fn(),
  selectDiagEntry: vi.fn(),
  deleteTranscriptEntries: vi.fn(),
};

vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign(
    (selector: (s: typeof debateState) => unknown) => selector(debateState),
    { getState: () => debateState },
  ),
}));

vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: unknown) => fn }));

// Controllable flag mock — every flag defaults off, matching production.
const mockFlags: Record<string, boolean> = {};
vi.mock('../../hooks/useFeatureFlags', () => ({
  useFlag: (name: string) => mockFlags[name] ?? false,
}));

vi.mock('../../hooks/useCommentStore', () => ({
  COMMENT_TYPE_META: {},
  useCommentStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = {
      commentsFile: null,
      filters: { types: new Set(), authors: new Set(), searchText: '', showResolved: true },
      focusedCommentId: null,
      focusComment: vi.fn(),
      setSidebarOpen: vi.fn(),
      toggleSidebar: vi.fn(),
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector({}),
    { getState: () => ({ policyRegistry: null }) },
  ),
}));
vi.mock('@bridge', () => ({
  api: { focusNodeInMainWindow: vi.fn(), clipboardWriteText: vi.fn(), openExternal: vi.fn() },
}));

vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => null }));
vi.mock('./TaxonomyRefs', () => ({ TaxonomyRefsSection: () => <div data-testid="taxonomy-refs" /> }));
vi.mock('../../utils/lineageMatcher', () => ({ lineageMarkdownComponents: {}, extractLineageNames: () => [] }));
vi.mock('../../utils/vocabularyAnnotations', () => ({ getDebateMarkdownComponents: () => ({}) }));

import { StatementCard, FactCheckCard, ProbingCard } from './StatementCard';
import { resetTurnCollapse, expandAllTurns, collapseEarlierTurns, turnIdsOf } from './turnCollapse';
import { ViewTierContext } from './viewTier';
import { act } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';

// ── Fixtures ─────────────────────────────────────────────────

function makeEntry(over: Partial<TranscriptEntry> = {}): TranscriptEntry {
  return {
    id: 'e1',
    timestamp: '2026-01-01T00:00:00Z',
    type: 'statement',
    speaker: 'accelerationist',
    content: 'One two three four five.',
    taxonomy_refs: [],
    display_tier: 'detailed',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  delete mockFlags.DEBATE_CHAT_REDESIGN;
  resetTurnCollapse();
  debateState.activeDebate = { id: 'd1', transcript: [], speaker_models: {} };
  // jsdom lacks matchMedia; StatementCard's tier-change effect reads it.
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
  }
});

/** A debate of n statement turns, e1..en, each with its own text. */
function setTranscript(n: number, over: (i: number) => Partial<TranscriptEntry> = () => ({})): TranscriptEntry[] {
  const transcript = Array.from({ length: n }, (_, k) => makeEntry({ id: `e${k + 1}`, content: `Turn ${k + 1} claim. More detail follows here.`, ...over(k + 1) }));
  debateState.activeDebate = { id: 'd1', transcript, speaker_models: {} };
  return transcript;
}
function renderAll(transcript: TranscriptEntry[], props: Record<string, unknown> = {}) {
  return render(<>{transcript.map(e => <StatementCard key={e.id} entry={e} {...props} />)}</>);
}
const collapsedIds = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('.debate-statement-collapsed')).map(el => el.getAttribute('data-entry-id'));

describe('StatementCard collapse: which turns start collapsed (t/701 §8)', () => {
  it('3 turns or fewer: every turn is open, each with a caret', () => {
    const { container } = renderAll(setTranscript(3));
    expect(collapsedIds(container)).toEqual([]);
    expect(screen.getAllByRole('button', { name: /collapse this turn/i })).toHaveLength(3);
  });

  it('more than 3 turns: all but the 2 newest start collapsed', () => {
    const { container } = renderAll(setTranscript(5));
    expect(collapsedIds(container)).toEqual(['e1', 'e2', 'e3']);
    expect(container.querySelectorAll('.debate-statement-body')).toHaveLength(2);
  });

  it('is not behind DEBATE_CHAT_REDESIGN: the same with the flag on', () => {
    mockFlags.DEBATE_CHAT_REDESIGN = true;
    const { container } = renderAll(setTranscript(5));
    expect(collapsedIds(container)).toEqual(['e1', 'e2', 'e3']);
  });

  it('a probing card is not a turn; a fact check is (t/764)', () => {
    const transcript = setTranscript(3);
    transcript.push(makeEntry({ id: 'p1', type: 'probing' }), makeEntry({ id: 'f1', type: 'fact-check' }));
    expect(turnIdsOf(transcript)).toEqual(['e1', 'e2', 'e3', 'f1']);
  });

  it('when a new turn arrives, the third most recent collapses, unless the user opened it by hand', async () => {
    const user = userEvent.setup();
    const first = renderAll(setTranscript(4));
    expect(collapsedIds(first.container)).toEqual(['e1', 'e2']);
    // The user opens e2 by hand; e3 is open only because it is one of the 2 newest.
    await user.click(screen.getAllByRole('button', { name: /expand this turn/i })[1]);
    expect(collapsedIds(first.container)).toEqual(['e1']);
    first.unmount();
    const { container } = renderAll(setTranscript(5));
    expect(collapsedIds(container)).toEqual(['e1', 'e3']);
  });

  it('a turn appended to the same transcript array is counted: the third most recent collapses', () => {
    // The store can add a turn by mutating the transcript in place, so the array identity
    // the cards hold does not change. The rule must still see the new length.
    const transcript = setTranscript(4);
    const { container, rerender } = renderAll(transcript);
    expect(collapsedIds(container)).toEqual(['e1', 'e2']);

    transcript.push(makeEntry({ id: 'e5', content: 'Turn 5 claim. More detail follows here.' }));
    expect(debateState.activeDebate.transcript).toBe(transcript);
    rerender(<>{transcript.map(e => <StatementCard key={e.id} entry={e} />)}</>);

    expect(collapsedIds(container)).toEqual(['e1', 'e2', 'e3']);
  });
});

describe('StatementCard collapse: the collapsed row (t/701 §8)', () => {
  it('shows speaker, kind and the claim, and no body', () => {
    const transcript = setTranscript(4, (i) => (i === 1 ? { type: 'opening', summaries: { brief: 'Old brief first sentence. Second sentence.', medium: 'm' } } : {}));
    const { container } = renderAll(transcript);
    const row = container.querySelector('[data-entry-id="e1"]') as HTMLElement;
    expect(row.querySelector('.debate-statement-speaker')?.textContent).toBe('Accelerationist');
    expect(row.querySelector('.debate-statement-kind')?.textContent).toBe('· Opening statement');
    // t/1447: the collapsed row shows the whole 2-3 sentence brief, not its first sentence.
    expect(row.querySelector('.debate-statement-collapsed-claim')?.textContent).toBe('Old brief first sentence. Second sentence.');
    expect(row.querySelector('.debate-statement-body')).toBeNull();
    expect(row.querySelector('.debate-tier-pills')).toBeNull();
  });

  it('puts the claim on its own line under speaker and kind (t/761)', () => {
    const { container } = renderAll(setTranscript(4, (i) => (i === 1 ? { type: 'opening' } : {})));
    const row = container.querySelector('[data-entry-id="e1"]') as HTMLElement;
    const line = row.querySelector('.debate-statement-collapsed-line') as HTMLElement;
    const claim = row.querySelector('.debate-statement-collapsed-claim') as HTMLElement;
    expect(line.querySelector('.debate-statement-speaker')).not.toBeNull();
    expect(line.querySelector('.debate-statement-kind')?.textContent).toBe('· Opening statement');
    expect(line.contains(claim)).toBe(false);
    expect(claim.parentElement).toBe(line.parentElement);
  });

  it('shows the brief, not brief_claim, which stays the expanded Brief claim (t/1447)', () => {
    const transcript = setTranscript(4, (i) => (i === 1 ? { summaries: { brief: 'The brief says this. And then that. And a third thing.', medium: 'm', brief_claim: 'The structured claim.', brief_points: ['p1', 'p2'] } as TranscriptEntry['summaries'] } : {}));
    const { container } = renderAll(transcript);
    expect(container.querySelector('[data-entry-id="e1"] .debate-statement-collapsed-claim')?.textContent).toBe('The brief says this. And then that. And a third thing.');
  });

  it('an unsummarized turn shows the lead sentences of the statement (t/1447)', () => {
    const { container } = renderAll(setTranscript(4));
    expect(container.querySelector('[data-entry-id="e1"] .debate-statement-collapsed-claim')?.textContent).toBe('Turn 1 claim. More detail follows here.');
  });

  it('a brief over about 60 words is clamped at 5 lines by class; a shorter one is not (t/1447, Design)', () => {
    const long = Array.from({ length: 70 }, (_, i) => `w${i}`).join(' ') + '.';
    const { container } = renderAll(setTranscript(4, (i) => (i === 1 ? { summaries: { brief: long, medium: 'm' } } : {})));
    expect(container.querySelector('[data-entry-id="e1"] .debate-statement-collapsed-claim')?.classList.contains('is-long')).toBe(true);
    expect(container.querySelector('[data-entry-id="e2"] .debate-statement-collapsed-claim')?.classList.contains('is-long')).toBe(false);
  });

  it('the caret says the row is collapsed (aria-expanded) and opens it on click', async () => {
    const user = userEvent.setup();
    const { container } = renderAll(setTranscript(4));
    const caret = screen.getAllByRole('button', { name: /expand this turn/i })[0];
    expect(caret).toHaveAttribute('aria-expanded', 'false');
    await user.click(caret);
    expect(collapsedIds(container)).toEqual(['e2']);
    expect(screen.getAllByRole('button', { name: /collapse this turn/i })[0]).toHaveAttribute('aria-expanded', 'true');
  });

  it('a click anywhere on the collapsed row opens it', async () => {
    const user = userEvent.setup();
    const { container } = renderAll(setTranscript(4));
    await user.click(container.querySelector('[data-entry-id="e1"] .debate-statement-collapsed-claim') as HTMLElement);
    expect(collapsedIds(container)).toEqual(['e2']);
  });

  it('toggles from the keyboard: Enter and Space on the caret', async () => {
    const user = userEvent.setup();
    const { container } = renderAll(setTranscript(4));
    await user.tab();
    expect(screen.getAllByRole('button', { name: /expand this turn/i })[0]).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(collapsedIds(container)).toEqual(['e2']);
    await user.keyboard(' ');
    expect(collapsedIds(container)).toEqual(['e1', 'e2']);
  });

  it('an open turn can be collapsed by hand, also one of the 2 newest', async () => {
    const user = userEvent.setup();
    const { container } = renderAll(setTranscript(2));
    await user.click(screen.getAllByRole('button', { name: /collapse this turn/i })[1]);
    expect(collapsedIds(container)).toEqual(['e2']);
  });

  it('a turn holding a find-in-debate match is shown open', () => {
    const { container } = renderAll(setTranscript(4), { findQuery: 'Turn 1' });
    expect(collapsedIds(container)).toEqual(['e2']);
  });
});

describe('a collapsed fact check (t/764 §4)', () => {
  it('is two lines: label, pill and the target on line 1, the finding on line 2; the caret opens it', async () => {
    const user = userEvent.setup();
    const turns = setTranscript(4);
    const fc = makeEntry({
      id: 'f1', type: 'fact-check', speaker: 'system', content: 'body',
      metadata: { fact_check: { verdict: 'disputed', explanation: 'Reasoning.', checked_text: 'The claim', finding: 'Disputed. Studies disagree.', target_an_id: 'AN-1' } },
    });
    // Two newer turns after it keep it outside "the 2 newest".
    const transcript = [turns[0], fc, turns[1], turns[2], turns[3]];
    debateState.activeDebate = { id: 'd1', transcript, speaker_models: {}, argument_network: { nodes: [{ id: 'AN-1', source_entry_id: 'e1' }] } };
    const { container } = render(<>{transcript.map(e => (e.type === 'fact-check' ? <FactCheckCard key={e.id} entry={e} /> : <StatementCard key={e.id} entry={e} />))}</>);
    const row = container.querySelector('[data-entry-id="f1"]') as HTMLElement;
    expect(row.classList.contains('debate-statement-collapsed')).toBe(true);
    const line = row.querySelector('.debate-statement-collapsed-line') as HTMLElement;
    expect(line.textContent).toContain('Fact check');
    expect(line.textContent).toContain('DISPUTED');
    expect(line.textContent).toContain('of Accelerationist · Response');
    expect(row.querySelector('.debate-statement-collapsed-claim')?.textContent).toBe('Disputed. Studies disagree.');
    expect(line.querySelector('button')).toBeNull();
    await user.click(row.querySelector('.debate-statement-collapse-btn') as HTMLElement);
    // The open card is a different component, so look the row up again.
    const open = container.querySelector('[data-entry-id="f1"]') as HTMLElement;
    expect(open.classList.contains('debate-statement-collapsed')).toBe(false);
    expect(open.querySelector('.debate-fact-check-finding')?.textContent).toBe('Disputed. Studies disagree.');
  });
});

describe('a collapsed fact check with no web sources (t/1175)', () => {
  it("'none' shows the neutral pill and a 'no web sources' tag; a grounded one has neither", () => {
    const turns = setTranscript(4);
    const mk = (id: string, g?: string) => makeEntry({
      id, type: 'fact-check', speaker: 'system', content: 'body',
      metadata: { fact_check: { verdict: 'supported', explanation: 'R.', checked_text: 'c', finding: 'Accurate.', web_search_citations: [{ uri: 'https://example.org/a', title: 'A', segments: [] }], ...(g ? { web_search_grounding: g } : {}) } },
    });
    const transcript = [turns[0], mk('fn', 'none'), mk('fg', 'google'), turns[1], turns[2], turns[3]];
    debateState.activeDebate = { id: 'd1', transcript, speaker_models: {} };
    const { container } = render(<>{transcript.map(e => (e.type === 'fact-check' ? <FactCheckCard key={e.id} entry={e} /> : <StatementCard key={e.id} entry={e} />))}</>);
    const none = container.querySelector('[data-entry-id="fn"]') as HTMLElement;
    expect(none.classList.contains('debate-statement-collapsed')).toBe(true);
    expect(none.querySelector('.debate-fact-check-no-sources')?.textContent).toBe('no web sources');
    expect(none.querySelector('.debate-fact-check-verdict')?.textContent).toBe('SUPPORTED');
    expect(none.querySelector('.debate-fact-check-supported')).toBeNull();
    const grounded = container.querySelector('[data-entry-id="fg"]') as HTMLElement;
    expect(grounded.querySelector('.debate-fact-check-no-sources')).toBeNull();
    expect(grounded.classList.contains('debate-fact-check-supported')).toBe(true);
  });
});

describe('Expand all turns / Collapse earlier turns (t/701 §8)', () => {
  it('expand all opens every turn; collapse earlier restores the rule', () => {
    const transcript = setTranscript(5);
    const { container } = renderAll(transcript);
    act(() => expandAllTurns('d1', turnIdsOf(transcript)));
    expect(collapsedIds(container)).toEqual([]);
    act(() => collapseEarlierTurns('d1'));
    expect(collapsedIds(container)).toEqual(['e1', 'e2', 'e3']);
  });

  it('the state belongs to one debate and is not written to the entries', () => {
    const transcript = setTranscript(5);
    act(() => expandAllTurns('other-debate', turnIdsOf(transcript)));
    const { container } = renderAll(transcript);
    expect(collapsedIds(container)).toEqual(['e1', 'e2', 'e3']);
    expect(debateState.setEntryDisplayTier).not.toHaveBeenCalled();
    expect(Object.keys(transcript[0])).not.toContain('collapsed');
  });
});

describe('every card header starts with its statement label (t/1678)', () => {
  const labelOf = (el: Element) => el.querySelector('.stmt-label')?.textContent;
  it('a collapsed turn: caret, label, then the speaker on line 1; an open turn: caret, label, speaker', () => {
    const transcript = setTranscript(5);
    const { container } = render(<>{transcript.map((e, i) => <StatementCard key={e.id} entry={e} statementId={`S${i + 1}`} />)}</>);
    const collapsed = container.querySelector('[data-entry-id="e1"] .debate-statement-collapsed-line') as HTMLElement;
    expect(labelOf(collapsed)).toBe('Statement S1');
    expect(collapsed.firstElementChild?.classList.contains('stmt-label')).toBe(true);
    const open = container.querySelector('[data-entry-id="e5"] .debate-statement-header') as HTMLElement;
    const kids = [...open.children].map(c => c.getAttribute('class') ?? '');
    expect(kids.indexOf('stmt-label')).toBeGreaterThan(-1);
    expect(kids.indexOf('stmt-label')).toBeLessThan(kids.findIndex(c => c.includes('debate-statement-speaker')));
    expect(labelOf(open)).toBe('Statement S5');
  });

  it('t/2499: the probing card names its speaker Moderator, never Facilitator or System', () => {
    const probe = makeEntry({ id: 'p1', type: 'probing', speaker: 'system', content: '', metadata: { probing_questions: [] } });
    debateState.activeDebate = { id: 'd1', transcript: [probe], speaker_models: {}, argument_network: { nodes: [] } };
    const { container } = render(<ProbingCard entry={probe} statementId="S1" />);
    const who = container.querySelector('.debate-statement-speaker');
    expect(who?.textContent).toBe('Moderator');
    expect((who as HTMLElement).getAttribute('style')).toContain('--color-moderator'); // t/2552: the moderator colour
    expect(container.textContent).not.toMatch(/Facilitator|System/);
  });

  it('a fact check, open and collapsed, and a probing card carry it too; the Synthesis card keeps its own name', () => {
    const turns = setTranscript(4);
    const fc = makeEntry({ id: 'f1', type: 'fact-check', speaker: 'system', content: 'b', metadata: { fact_check: { verdict: 'disputed', checked_text: 'c', finding: 'F.', target_an_id: 'AN-1' } } });
    const probe = makeEntry({ id: 'p1', type: 'probing', speaker: 'system', content: '', metadata: { probing_questions: [] } });
    const synth = makeEntry({ id: 's1', type: 'concluding', speaker: 'system', content: 'Synthesis text.' });
    const transcript = [turns[0], fc, turns[1], turns[2], turns[3], probe, synth];
    debateState.activeDebate = { id: 'd1', transcript, speaker_models: {}, argument_network: { nodes: [{ id: 'AN-1', source_entry_id: 'e1' }] } };
    const { container } = render(<>
      <FactCheckCard entry={fc} statementId="S2" />
      <ProbingCard entry={probe} statementId="S6" />
      <StatementCard entry={synth} statementId="S7" />
    </>);
    const collapsedFc = container.querySelector('[data-entry-id="f1"] .debate-statement-collapsed-line') as HTMLElement;
    expect(collapsedFc.firstElementChild?.classList.contains('stmt-label')).toBe(true);
    expect(labelOf(collapsedFc)).toBe('Statement S2');
    expect(labelOf(container.querySelector('.debate-type-probing') as HTMLElement)).toBe('Statement S6');
    expect(container.querySelector('#stmt-S6')).not.toBeNull(); // the cross-reference anchor stays
    expect(labelOf(container.querySelector('.concluding-eyebrow')?.closest('.debate-statement-header') as HTMLElement)).toBeUndefined();
    expect(container.querySelector('.concluding-eyebrow')?.textContent).toBe('Synthesis');
  });

  it('an open fact check puts the label before "Fact check", and its target link says where it goes', () => {
    const turns = setTranscript(3);
    const fc = makeEntry({ id: 'f1', type: 'fact-check', speaker: 'system', content: 'b', metadata: { fact_check: { verdict: 'disputed', checked_text: 'c', finding: 'F.', target_an_id: 'AN-1' } } });
    const transcript = [turns[0], turns[1], fc];
    debateState.activeDebate = { id: 'd1', transcript, speaker_models: {}, argument_network: { nodes: [{ id: 'AN-1', source_entry_id: 'e1' }] } };
    const { container } = render(<FactCheckCard entry={fc} statementId="S3" />);
    const header = container.querySelector('.debate-statement-header') as HTMLElement;
    const parts = [...header.children].map(c => c.getAttribute('class') ?? '');
    expect(parts.findIndex(c => c === 'stmt-label')).toBeLessThan(parts.findIndex(c => c.includes('debate-fact-check-header-label')));
    expect(labelOf(header)).toBe('Statement S3');
    const link = container.querySelector('.debate-fact-check-target-link') as HTMLElement;
    expect(link.getAttribute('title')).toBe('Go to statement S1 · Accelerationist, Response'); // the target is e1, the first statement
  });
});

describe('the Transcript view starts every statement full and open (t/1803, PI t/1801)', () => {
  const renderIn = (tier: 'brief' | 'detailed', transcript: TranscriptEntry[]) =>
    render(<ViewTierContext.Provider value={tier}>{transcript.map(e => <StatementCard key={e.id} entry={e} />)}</ViewTierContext.Provider>);
  it('Transcript: no turn is collapsed, earlier ones included; Brief keeps the rule (the oldest three collapsed)', () => {
    const transcript = setTranscript(5);
    const t = renderIn('detailed', transcript);
    expect(collapsedIds(t.container)).toEqual([]);
    t.unmount();
    const b = renderIn('brief', transcript);
    expect(collapsedIds(b.container)).toEqual(['e1', 'e2', 'e3']);
  });
  it('Collapse earlier turns stays a choice the reader makes: in the Transcript view it then collapses the earlier turns', () => {
    const transcript = setTranscript(5);
    const { container } = renderIn('detailed', transcript);
    expect(collapsedIds(container)).toEqual([]);
    act(() => collapseEarlierTurns('d1'));
    expect(collapsedIds(container)).toEqual(['e1', 'e2', 'e3']);
    act(() => expandAllTurns('d1', turnIdsOf(transcript)));
    expect(collapsedIds(container)).toEqual([]);
  });
});
