// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2157 (PI report, Design t/2157#4): the toolbar's View: Statement | Why | How changes what a collapsed turn card shows. The regression test for the
// bug: no test had rendered a collapsed card and changed the view mode.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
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
  defaultDisplayTier: 'brief' as string,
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

// The taxonomy store's loaded state and the node-label lookup are controllable, for the topic-driven 'taxonomy loaded' test (TL p/11#527).
const taxonomy = vi.hoisted(() => ({ state: {} as Record<string, unknown>, resolveLabels: false }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector(taxonomy.state),
    { getState: () => ({ policyRegistry: null }) },
  ),
}));
vi.mock('./utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./utils')>()),
  getNodeLabel: (id: string) => (taxonomy.resolveLabels ? `Resolved ${id}` : id),
}));
vi.mock('@bridge', () => ({
  api: { focusNodeInMainWindow: vi.fn(), clipboardWriteText: vi.fn(), openExternal: vi.fn() },
}));

vi.mock('./ClaimsView', () => ({ ClaimsView: () => <div data-testid="claims-view" /> }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => null }));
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
    id: 'e1', timestamp: '2026-01-01T00:00:00Z', type: 'statement', speaker: 'accelerationist',
    content: 'One two three four five.', taxonomy_refs: [], ...over,
  };
}
const REFS = [
  { node_id: 'acc-beliefs-093', label: 'Host-First Liability', relevance: 'r', relevance_score: 0.9 },
  { node_id: 'saf-desires-001', label: 'Safe deployment', relevance: 'r', relevance_score: 0.5 },
  { node_id: 'skp-beliefs-002', label: 'Compute is a weak proxy', relevance: 'r', relevance_score: 0.4 },
];
const NETWORK = {
  nodes: [
    { id: 'AN-1', text: 'Claim one', speaker: 'accelerationist', source_entry_id: 'e1' },
    { id: 'AN-2', text: 'Claim two', speaker: 'accelerationist', source_entry_id: 'e1' },
  ],
  edges: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  resetTurnCollapse();
  debateState.defaultDisplayTier = 'brief';
  taxonomy.state = {}; taxonomy.resolveLabels = false;
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
  }
});

/** Five turns: e1..e3 start collapsed in the Brief view (the t/783 rule), e4 and e5 open. e1 cites 3 nodes and has a plan; e2 cites none and has no plan. */
function setDebate(over: (i: number) => Partial<TranscriptEntry> = () => ({}), network: unknown = NETWORK) {
  const transcript = Array.from({ length: 5 }, (_, k) => makeEntry({
    id: `e${k + 1}`, content: `Turn ${k + 1} claim. More detail follows here.`,
    taxonomy_refs: k === 0 ? REFS : [],
    metadata: k === 0 ? { focus_point: 'Whether a compute threshold is the right legal trigger' } : undefined,
    ...over(k + 1),
  }));
  debateState.activeDebate = { id: 'd1', transcript, speaker_models: {}, argument_network: network } as never;
  return transcript;
}
const show = (transcript: TranscriptEntry[], viewTier: 'brief' | 'detailed' | null = 'brief', topic?: TopicContext) =>
  renderWithTopic(<ViewTierContext.Provider value={viewTier}>{transcript.map(e => <StatementCard key={e.id} entry={e} />)}</ViewTierContext.Provider>, topic);
const card = (container: HTMLElement, id: string) => container.querySelector(`[data-entry-id="${id}"]`) as HTMLElement;
const lineOf = (container: HTMLElement, id: string) => card(container, id).querySelector('.debate-collapsed-mode')?.textContent ?? null;

describe('t/2157: the View switch changes what a COLLAPSED card shows (Brief view)', () => {
  it('Statement adds no line; Why adds the Why line; How adds the How line; the card stays collapsed throughout', () => {
    const transcript = setDebate();
    const { container, rerender } = show(transcript);
    expect(card(container, 'e1').className).toContain('debate-statement-collapsed');
    expect(lineOf(container, 'e1')).toBeNull();

    debateState.defaultDisplayTier = 'why';
    rerender(<ViewTierContext.Provider value="brief">{transcript.map(e => <StatementCard key={e.id} entry={e} />)}</ViewTierContext.Provider>);
    expect(card(container, 'e1').className).toContain('debate-statement-collapsed');
    // Desires come first in the card's own Why tab, so the first node is the desire.
    expect(lineOf(container, 'e1')).toBe('Why: 3 nodes,saf-desires-001 Safe deployment, +2 more');

    debateState.defaultDisplayTier = 'reasoning';
    rerender(<ViewTierContext.Provider value="brief">{transcript.map(e => <StatementCard key={e.id} entry={e} />)}</ViewTierContext.Provider>);
    expect(card(container, 'e1').className).toContain('debate-statement-collapsed');
    expect(lineOf(container, 'e1')).toBe('How: 2 claims.Focus: Whether a compute threshold is the right legal trigger');

    debateState.defaultDisplayTier = 'brief';
    rerender(<ViewTierContext.Provider value="brief">{transcript.map(e => <StatementCard key={e.id} entry={e} />)}</ViewTierContext.Provider>);
    expect(lineOf(container, 'e1')).toBeNull();
  });

  it('the three modes show three different things on the first collapsed card (the PI bug: no visible change)', () => {
    const transcript = setDebate();
    const seen = new Set<string | null>();
    for (const tier of ['brief', 'why', 'reasoning']) {
      debateState.defaultDisplayTier = tier;
      const { container, unmount } = show(transcript);
      seen.add(`${card(container, 'e1').textContent}`);
      unmount();
    }
    expect(seen.size).toBe(3);
  });

  it('a collapsed card with no nodes says so (Why) and with no plan says so (How); neither is blank', () => {
    const transcript = setDebate(() => ({}), { nodes: [], edges: [] });
    debateState.defaultDisplayTier = 'why';
    const why = show(transcript);
    expect(lineOf(why.container, 'e2')).toBe('Why: no taxonomy nodes cited');
    why.unmount();
    debateState.defaultDisplayTier = 'reasoning';
    const how = show(transcript);
    expect(lineOf(how.container, 'e2')).toBe('How: no plan recorded');
  });

  it('while the debate is still generating and has no argument network yet, How reads loading', () => {
    const transcript = setDebate(() => ({}), null);
    debateState.defaultDisplayTier = 'reasoning';
    (debateState as { debateGenerating: unknown }).debateGenerating = { stage: 'x' };
    const { container } = show(transcript);
    expect(lineOf(container, 'e1')).toBe('How: loading');
    (debateState as { debateGenerating: unknown }).debateGenerating = null;
  });

  it('a collapsed card with its own override shows THAT mode line and the override dot; an override to Statement adds no line', () => {
    const transcript = setDebate(i => (i === 1 ? { display_tier: 'why' } : i === 2 ? { display_tier: 'brief' } : {}));
    debateState.defaultDisplayTier = 'reasoning';
    const { container } = show(transcript);
    expect(lineOf(container, 'e1')).toMatch(/^Why: 3 nodes,/);
    // Design (p/14#606): one rule for every overridden collapsed card: a dot in the header row, named, whatever its mode.
    const dot = (id: string) => card(container, id).querySelector('.debate-statement-collapsed-line .debate-collapsed-override-dot');
    expect(dot('e1')?.getAttribute('aria-label')).toBe('Shows Why; the page is set to How');
    expect(dot('e1')?.getAttribute('title')).toBe('Shows Why; the page is set to How');
    expect(lineOf(container, 'e2')).toBeNull();
    expect(dot('e2')?.getAttribute('aria-label')).toBe('Shows Statement; the page is set to How');
    expect(lineOf(container, 'e3')).toMatch(/^How: /);
    expect(dot('e3')).toBeNull();
  });

  it('pressing the row expands the card on the global mode, as today', async () => {
    const transcript = setDebate();
    debateState.defaultDisplayTier = 'why';
    const { container } = show(transcript);
    await userEvent.click(within(card(container, 'e1')).getByRole('button', { name: /expand this turn/i }));
    expect(card(container, 'e1').className).not.toContain('debate-statement-collapsed');
    expect(card(container, 'e1').querySelector('.debate-collapsed-mode')).toBeNull();
    expect(card(container, 'e1').querySelector('.debate-statement-body')).not.toBeNull(); // the body is there now, on the Why mode
  });
});

describe('t/2157: the same switch in the Transcript view (every card open)', () => {
  it('an open card shows its Statement text in Statement mode and not in Why or How', () => {
    const transcript = setDebate();
    for (const [tier, hasText] of [['detailed', true], ['why', false], ['reasoning', false]] as const) {
      debateState.defaultDisplayTier = tier;
      const { container, unmount } = show(transcript, 'detailed');
      // Transcript view: every turn starts open.
      expect(container.querySelectorAll('.debate-statement-collapsed')).toHaveLength(0);
      expect(card(container, 'e1').textContent?.includes('Turn 1 claim. More detail follows here.')).toBe(hasText);
      unmount();
    }
  });
});

/** A topic that is not the AI one: two camps, 'pro' and 'con' (TL p/11#527: no code may assume accelerationist, safetyist and skeptic). */
function nonAiTopic(): TopicContext {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'pro-con-topic' };
  const [first, second] = manifest.camps;
  manifest.camps = [{ ...first, key: 'pro', prefix: 'pro', label: 'Pro' }, { ...second, key: 'con', prefix: 'con', label: 'Con' }] as never;
  return createTopicContext(manifest, { packRoot: '<test>' });
}

describe('t/2157: the Why line resolves its labels when THE TOPIC\'s taxonomy has loaded (TL p/11#527)', () => {
  it('a topic with other camps: the three AI camps loading changes nothing; its own camps plus situations do', () => {
    const topic = nonAiTopic();
    expect(topic.campKeys).toEqual(['pro', 'con']);
    const transcript = setDebate(i => (i === 1 ? { taxonomy_refs: [{ node_id: 'pro-beliefs-001', relevance: 'r' }] } : {}));
    debateState.defaultDisplayTier = 'why';
    // A new element each time: React skips a re-render for the same element object.
    const ui = () => <ViewTierContext.Provider value="brief">{transcript.map(e => <StatementCard key={e.id} entry={e} />)}</ViewTierContext.Provider>;
    const r = show(transcript, 'brief', topic);
    expect(lineOf(r.container, 'e1')).toBe('Why: 1 node,pro-beliefs-001'); // nothing loaded: the id alone
    taxonomy.resolveLabels = true;
    taxonomy.state = { accelerationist: {}, safetyist: {}, skeptic: {}, situations: {} };
    r.rerender(ui());
    expect(lineOf(r.container, 'e1')).toBe('Why: 1 node,pro-beliefs-001'); // the AI camps are not this topic's camps: still unloaded
    taxonomy.state = { pro: {}, con: null, situations: {} };
    r.rerender(ui());
    expect(lineOf(r.container, 'e1')).toBe('Why: 1 node,pro-beliefs-001'); // one camp of the topic still unloaded
    taxonomy.state = { pro: {}, con: {}, situations: {} };
    r.rerender(ui());
    expect(lineOf(r.container, 'e1')).toBe('Why: 1 node,pro-beliefs-001 Resolved pro-beliefs-001'); // its own camps loaded: labels resolve
  });
});

describe('t/2157: the Why line names the first node in the order of the own Why tab of the card (Quality p/19#133)', () => {
  it('a Situation listed first in taxonomy_refs does not lead; the BDI node does, and Desires come before Beliefs', () => {
    const transcript = setDebate(i => (i === 1 ? { taxonomy_refs: [
      { node_id: 'sit-001', label: 'A situation', relevance: 'r', relevance_score: 1 },
      { node_id: 'acc-beliefs-093', label: 'A belief', relevance: 'r', relevance_score: 0.9 },
      { node_id: 'saf-desires-001', label: 'A desire', relevance: 'r', relevance_score: 0.1 },
    ] } : {}));
    debateState.defaultDisplayTier = 'why';
    const { container } = show(transcript);
    expect(lineOf(container, 'e1')).toBe('Why: 3 nodes,saf-desires-001 A desire, +2 more');
  });
});
