// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1605 (Quality survivors on #6357): StatementCard passes renderVocabMark to the markdown components and the focus request to the
// Vocabulary view, and gives useVocabMarks the speaker and a callback that switches the entry to the terms tier.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: {} }));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

const debateState = {
  activeDebate: { transcript: [], speaker_models: {} } as Record<string, unknown>,
  responseLength: 'detailed',
  defaultDisplayTier: undefined as string | undefined,
  setEntryDisplayTier: vi.fn(),
  askQuestion: vi.fn(),
  debateGenerating: null,
  diagnosticsEnabled: false,
  toggleDiagnostics: vi.fn(),
  selectDiagEntry: vi.fn(),
  deleteTranscriptEntries: vi.fn(),
};

const markHook = { vocabFocus: { term: 'safety', nonce: 3 }, renderVocabMark: () => null };
const hookCalls: unknown[][] = [];
vi.mock('./useVocabMarks', () => ({ useVocabMarks: (...a: unknown[]) => { hookCalls.push(a); return markHook; } }));
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign(
    (selector: (s: typeof debateState) => unknown) => selector(debateState),
    { getState: () => debateState },
  ),
}));

vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: unknown) => fn }));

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

vi.mock('./ClaimsView', () => ({ ClaimsView: () => <div data-testid="claims-view" /> }));
const vocabViewProps: Array<Record<string, unknown>> = [];
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: (p: Record<string, unknown>) => { vocabViewProps.push(p); return <div data-testid="vocab-terms-view" />; } }));
vi.mock('./TaxonomyRefs', () => ({
  TaxonomyRefsSection: () => <div data-testid="taxonomy-refs" />,
  BdiGroundingView: ({ collapsibleGroups }: { collapsibleGroups?: boolean }) => <div data-testid="bdi-grounding-view" data-collapsible={String(!!collapsibleGroups)} />,
}));
vi.mock('../../utils/lineageMatcher', () => ({ lineageMarkdownComponents: {}, extractLineageNames: () => [] }));
const mdComponentArgs: unknown[][] = [];
vi.mock('../../utils/vocabularyAnnotations', () => ({ getDebateMarkdownComponents: (...a: unknown[]) => { mdComponentArgs.push(a); return {}; } }));

import { StatementCard } from './StatementCard';
import type { TranscriptEntry } from '@lib/debate/types';

function makeEntry(over: Partial<TranscriptEntry> = {}): TranscriptEntry {
  return {
    id: 'e1', timestamp: '2026-01-01T00:00:00Z', type: 'statement', speaker: 'accelerationist', content: 'One two three four five.',
    taxonomy_refs: [], display_tier: 'terms',
    metadata: { vocabulary_resolutions: [{ colloquial: 'safety', canonical: 'safety (existential)', confidence: 'high' }] },
    ...over,
  } as TranscriptEntry;
}

beforeEach(() => {
  vi.clearAllMocks();
  vocabViewProps.length = 0;
  mdComponentArgs.length = 0;
  hookCalls.length = 0;
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
  }
});

describe('StatementCard vocabulary-mark wiring (t/1605)', () => {
  it('passes the mark renderer as the fourth argument of getDebateMarkdownComponents', () => {
    render(<StatementCard entry={makeEntry()} />);
    expect(mdComponentArgs.length).toBeGreaterThan(0);
    expect(mdComponentArgs[mdComponentArgs.length - 1][3]).toBe(markHook.renderVocabMark);
  });

  it('passes the focus request to the Vocabulary view', () => {
    render(<StatementCard entry={makeEntry()} />);
    expect(vocabViewProps.length).toBeGreaterThan(0);
    expect(vocabViewProps[vocabViewProps.length - 1].focusTerm).toBe(markHook.vocabFocus);
  });

  it('gives useVocabMarks the speaker and a callback that sets this entry to the terms tier', () => {
    render(<StatementCard entry={makeEntry()} />);
    const [speaker, showVocabulary] = hookCalls[hookCalls.length - 1] as [string, () => void];
    expect(speaker).toBe('accelerationist');
    showVocabulary();
    expect(debateState.setEntryDisplayTier).toHaveBeenCalledWith('e1', 'terms');
  });
});
