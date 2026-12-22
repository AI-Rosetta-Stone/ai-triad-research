// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2240 — debate prose was the one AI-markdown surface with no measure cap
// (`max-width: none`), while chat capped the same kind of text at 68ch. CSS
// can't read a feature flag, so the gate is a `debate-redesign` class on the
// card root; these tests pin that class to the flag rather than the 68ch value
// itself, which lives in StatementCard.css and isn't applied under jsdom.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithTopic as render } from '../../topic/testing';

// ── Mocks ────────────────────────────────────────────────────

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: {} }));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

const debateState = {
  activeDebate: { transcript: [], speaker_models: {} },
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

import { StatementCard } from './StatementCard';
import type { TranscriptEntry } from '@lib/debate/types';

function makeEntry(over: Partial<TranscriptEntry> = {}): TranscriptEntry {
  return {
    id: 'e1',
    timestamp: '2026-01-01T00:00:00Z',
    type: 'statement',
    speaker: 'accelerationist',
    content: 'Some statement prose.',
    taxonomy_refs: [],
    display_tier: 'detailed',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  delete mockFlags.DEBATE_CHAT_REDESIGN;
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
  }
});

describe('StatementCard prose measure (t/2240)', () => {
  it('leaves the card unscoped when the flag is off, so max-width stays none', () => {
    const { container } = render(<StatementCard entry={makeEntry()} />);
    expect(container.querySelector('.debate-statement')?.classList.contains('debate-redesign')).toBe(false);
  });

  it('scopes the card for the 68ch measure when the flag is on', () => {
    mockFlags.DEBATE_CHAT_REDESIGN = true;
    const { container } = render(<StatementCard entry={makeEntry()} />);
    expect(container.querySelector('.debate-statement')?.classList.contains('debate-redesign')).toBe(true);
  });

  it('keeps the speaker and type classes intact alongside the scope class', () => {
    mockFlags.DEBATE_CHAT_REDESIGN = true;
    const { container } = render(<StatementCard entry={makeEntry()} />);
    const card = container.querySelector('.debate-statement') as HTMLElement;
    expect(card.classList.contains('debate-speaker-accelerationist')).toBe(true);
    expect(card.classList.contains('debate-type-statement')).toBe(true);
  });
});

// t/1889 (docs/ux/debate-statement-readability.md): paragraphs for a long one-block statement, and the two-line initial.
const SENTENCE = 'This sentence has exactly eight plain words in it.';
const longText = (n: number) => Array.from({ length: n }, (_, i) => `Point ${i + 1} has exactly eight plain words here.`).join(' ');
const shown = (container: HTMLElement) => (container.querySelector('[data-testid="markdown"]') as HTMLElement).textContent ?? '';

describe('StatementCard paragraphs and initial (t/1889)', () => {
  it('splits a long one-block statement into paragraphs at render time', () => {
    const { container } = render(<StatementCard entry={makeEntry({ content: longText(24) })} />);
    expect(shown(container).split('\n\n').length).toBeGreaterThanOrEqual(3);
  });

  it('leaves a statement that already has a blank line, and a short one, as stored', () => {
    const stored = `${longText(12)}\n\n${longText(12)}`;
    expect(shown(render(<StatementCard entry={makeEntry({ content: stored })} />).container)).toBe(stored);
    const { container } = render(<StatementCard entry={makeEntry({ content: SENTENCE })} />);
    expect(container.textContent).toContain(SENTENCE);
  });

  it('t/2051: no statement carries an initial letter (a floated ::first-letter copies as "Iconcede")', () => {
    expect(render(<StatementCard entry={makeEntry({ content: longText(24) })} />).container.querySelector('.debate-statement-content')?.hasAttribute('data-initial')).toBe(false);
  });
});

// t/2710 (Design): a two-line drop cap in the camp colour (D-225 b) on a debater's first paragraph of 80+ plain characters.
describe('StatementCard drop cap (t/2710)', () => {
  const PLAIN = 'We concede the first point but the second one still stands, because the evidence has not changed.';
  const content = (c: HTMLElement) => c.querySelector('.debate-statement-content') as HTMLElement;
  it('marks a debater statement whose first paragraph is long plain text', () => {
    expect(content(render(<StatementCard entry={makeEntry({ content: PLAIN })} />).container).classList.contains('has-dropcap')).toBe(true);
  });
  it('does not mark a short paragraph, a list or heading start, a moderator line, or a one-letter first word (its space is lost on copy)', () => {
    for (const e of [makeEntry({ content: 'Short.' }), makeEntry({ content: `- ${PLAIN}` }), makeEntry({ content: `# ${PLAIN}` }), makeEntry({ speaker: 'system', type: 'system', content: PLAIN }), makeEntry({ content: PLAIN.replace('We concede', 'I concede') }), makeEntry({ content: PLAIN.replace('We concede', 'A prison year') })]) {
      const c = content(render(<StatementCard entry={e} />).container);
      expect(c?.classList.contains('has-dropcap') ?? false).toBe(false);
    }
  });
  it('is CSS only: the text is unchanged and only the first paragraph is targeted, in each camp colour', async () => {
    expect(shown(render(<StatementCard entry={makeEntry({ content: PLAIN })} />).container)).toBe(PLAIN);
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, 'StatementCard.css'), 'utf8');
    expect(css).toMatch(/\.has-dropcap > p:first-of-type::first-letter \{[^}]*initial-letter: 2/);
    for (const [camp, token] of [['accelerationist', 'acc'], ['safetyist', 'saf'], ['skeptic', 'skp']]) {
      expect(css).toContain(`.debate-speaker-${camp} .debate-statement-content.has-dropcap > p:first-of-type::first-letter { color: var(--color-${token}); }`);
    }
    expect(css).toMatch(/@media print \{[^@]*initial-letter: normal/);
  });
});
