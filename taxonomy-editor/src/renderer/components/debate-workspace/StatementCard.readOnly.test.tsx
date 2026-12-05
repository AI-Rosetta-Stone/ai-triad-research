// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1231: write controls (per-entry Delete, Explore This) are not offered in a read-only session. The permission source is
// the debate store's communityReadOnly, set for every community load (anonymous reader and signed-in non-owner alike) and
// false for a debate the user owns. The server remains the real gate; these tests pin that the UI stops offering the write.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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
  communityReadOnly: false,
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

vi.mock('./ClaimsView', () => ({ ClaimsView: () => <div data-testid="claims-view" /> }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => null }));
vi.mock('./TaxonomyRefs', () => ({ TaxonomyRefsSection: () => <div data-testid="taxonomy-refs" /> }));
vi.mock('../../utils/lineageMatcher', () => ({ lineageMarkdownComponents: {}, extractLineageNames: () => [] }));
vi.mock('../../utils/vocabularyAnnotations', () => ({ getDebateMarkdownComponents: () => ({}) }));

import { StatementCard, EntryDeleteControls } from './StatementCard';
import { useCanEditDebate } from './useCanEditDebate';
import { resetTurnCollapse } from './turnCollapse';
import type { TranscriptEntry } from '@lib/debate/types';

const entry = (over: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  id: 'e1', timestamp: '2026-01-01T00:00:00Z', type: 'statement', speaker: 'accelerationist', content: 'One two three four five.',
  taxonomy_refs: [], display_tier: 'detailed', ...over,
});
const exploreEntry = () => entry({ id: 'e2', speaker: 'system', type: 'system', content: 'Consider exploring: carbon pricing' });

beforeEach(() => {
  vi.clearAllMocks();
  resetTurnCollapse();
  debateState.communityReadOnly = false;
  debateState.activeDebate = { id: 'd1', transcript: [entry(), entry({ id: 'e3' })], speaker_models: {} };
  if (!window.matchMedia) window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
});

/** The three viewers of one debate: the owner (a personal session), a signed-in non-owner and an anonymous reader (both a community session). */
const VIEWERS = [
  { who: 'the owner (personal session)', readOnly: false, sees: true },
  { who: 'a signed-in non-owner (community session)', readOnly: true, sees: false },
  { who: 'an anonymous reader (community session)', readOnly: true, sees: false },
] as const;

describe('per-entry Delete on a statement card (t/1231)', () => {
  for (const v of VIEWERS) {
    it(`${v.who}: Delete ${v.sees ? 'is' : 'is not'} offered`, () => {
      debateState.communityReadOnly = v.readOnly;
      render(<StatementCard entry={entry()} entryIndex={0} totalEntries={2} />);
      expect(screen.queryAllByRole('button', { name: /^Delete this/ }).length > 0).toBe(v.sees);
    });
  }
  it('a read-only session shows no delete confirmation either', () => {
    debateState.communityReadOnly = true;
    const { container } = render(<StatementCard entry={entry()} entryIndex={0} totalEntries={2} />);
    expect(container.querySelector('.debate-entry-delete-confirm, .debate-entry-delete-actions')).toBeNull();
  });
});

describe('per-entry Delete on other entries (EntryDeleteControls, t/1231)', () => {
  for (const v of VIEWERS) {
    it(`${v.who}: the x button ${v.sees ? 'is' : 'is not'} rendered`, () => {
      debateState.communityReadOnly = v.readOnly;
      const { container } = render(<EntryDeleteControls entry={entry({ type: 'question' })} totalEntries={2} entryIndex={0} />);
      expect(!!container.querySelector('.debate-entry-delete-btn')).toBe(v.sees);
    });
  }
});

describe('Explore This (asks the debaters, so a write) (t/1231)', () => {
  for (const v of VIEWERS) {
    it(`${v.who}: Explore This ${v.sees ? 'is' : 'is not'} offered`, () => {
      debateState.communityReadOnly = v.readOnly;
      render(<StatementCard entry={exploreEntry()} />);
      expect(!!screen.queryByRole('button', { name: 'Explore This' })).toBe(v.sees);
    });
  }
});

describe('useCanEditDebate', () => {
  it('is the negation of the store flag', () => {
    const probe = () => { const C = () => <span data-testid="can">{String(useCanEditDebate())}</span>; return render(<C />); };
    debateState.communityReadOnly = false;
    expect(probe().getByTestId('can').textContent).toBe('true');
    debateState.communityReadOnly = true;
    expect(probe().getAllByTestId('can').pop()!.textContent).toBe('false');
  });
});
