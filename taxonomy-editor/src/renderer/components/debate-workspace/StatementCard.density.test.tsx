// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/701 (docs/ux/debate-statement-density.md): the statement card is less to take in at once.
// §1 structured Brief, §2 two lengths, §3 read-more link, §4 tab labels, §5 plain header,
// §6 turn symbols, §7 tagline. §8 (collapse) is in StatementCard.collapse.test.tsx.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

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
  defaultDisplayTier: undefined as string | undefined,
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

vi.mock('./ClaimsView', () => ({ ClaimsView: () => <div data-testid="claims-view" /> }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => <div data-testid="vocab-terms-view" /> }));
vi.mock('./TaxonomyRefs', () => ({
  TaxonomyRefsSection: () => <div data-testid="taxonomy-refs" />,
  BdiGroundingView: () => <div data-testid="bdi-grounding-view" />,
}));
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
    content: 'One two three four five.',
    taxonomy_refs: [],
    display_tier: 'detailed',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  debateState.defaultDisplayTier = undefined;
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
  }
});

const LONG = 'First sentence here. Second sentence here. Third sentence here. Fourth sentence here.';
const structured = { brief: 'Old brief.', medium: 'Old medium.', brief_claim: 'Labs should be simulated by default.', brief_points: ['Holmes (2017): no exam gain.', 'Finkelstein (2005): simulations matched.'] } as TranscriptEntry['summaries'];

describe('§1 Brief has a shape', () => {
  it('renders brief_claim as the claim and brief_points as bullets', () => {
    const { container } = render(<StatementCard entry={makeEntry({ display_tier: 'brief', content: LONG, summaries: structured })} />);
    expect(container.querySelector('.debate-brief-claim')?.textContent).toBe('Labs should be simulated by default.');
    expect(Array.from(container.querySelectorAll('.debate-brief-points li')).map(li => li.textContent)).toEqual(['Holmes (2017): no exam gain.', 'Finkelstein (2005): simulations matched.']);
    expect(screen.queryByText('Old brief.')).not.toBeInTheDocument();
  });

  it('an old debate without brief_claim shows the brief string as a paragraph', () => {
    const { container } = render(<StatementCard entry={makeEntry({ display_tier: 'brief', content: LONG, summaries: { brief: 'Old brief.', medium: 'Old medium.' } })} />);
    expect(container.querySelector('.debate-brief-claim')).toBeNull();
    expect(screen.getByTestId('markdown').textContent).toBe('Old brief.');
  });

  it('ignores malformed structured fields and falls back to the brief string', () => {
    const summaries = { brief: 'Old brief.', medium: 'm', brief_claim: '   ', brief_points: 'not a list' } as unknown as TranscriptEntry['summaries'];
    render(<StatementCard entry={makeEntry({ display_tier: 'brief', content: LONG, summaries })} />);
    expect(screen.getByTestId('markdown').textContent).toBe('Old brief.');
  });

  it('a statement that was never summarized shows its first two sentences', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'brief', content: LONG })} />);
    expect(screen.getByTestId('markdown').textContent).toBe('First sentence here. Second sentence here.');
  });
});

describe('§2 two lengths, not three', () => {
  it('a stored medium, per card or global, shows the Brief', () => {
    const first = render(<StatementCard entry={makeEntry({ display_tier: 'medium', content: LONG, summaries: { brief: 'Old brief.', medium: 'Old medium.' } })} />);
    expect(screen.getByTestId('markdown').textContent).toBe('Old brief.');
    first.unmount();
    debateState.defaultDisplayTier = 'medium';
    render(<StatementCard entry={makeEntry({ display_tier: undefined, content: LONG, summaries: { brief: 'Old brief.', medium: 'Old medium.' } })} />);
    expect(screen.getByTestId('markdown').textContent).toBe('Old brief.');
  });

  it('a stored detailed shows the full statement', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'detailed', content: LONG, summaries: structured })} />);
    expect(screen.getByTestId('markdown').textContent).toBe(LONG);
  });

  it('the card has no length dropdown', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'brief', content: LONG, summaries: structured })} />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});

describe('§3 every Brief says that more exists', () => {
  const words = Array.from({ length: 184 }, (_, i) => (i % 12 === 11 ? 'end.' : 'word')).join(' ');

  it('Brief: "Read full statement (≈N words)", N rounded to the nearest 10, not expanded', () => {
    debateState.defaultDisplayTier = 'brief';
    render(<StatementCard entry={makeEntry({ display_tier: undefined, content: words, summaries: structured })} />);
    const link = screen.getByRole('button', { name: 'Read full statement (≈180 words)' });
    expect(link).toHaveAttribute('aria-expanded', 'false');
  });

  it('clicking it shows this card in full: an override, because the debate is on Brief', async () => {
    const user = userEvent.setup();
    debateState.defaultDisplayTier = 'brief';
    render(<StatementCard entry={makeEntry({ display_tier: undefined, content: words, summaries: structured })} />);
    await user.click(screen.getByRole('button', { name: /Read full statement/ }));
    expect(debateState.setEntryDisplayTier).toHaveBeenCalledWith('e1', 'detailed');
  });

  it('Full: the link reads "Show brief" and is expanded; clicking it goes back to the debate-wide Brief by clearing the override', async () => {
    const user = userEvent.setup();
    debateState.defaultDisplayTier = 'medium';
    render(<StatementCard entry={makeEntry({ display_tier: 'detailed', content: words, summaries: structured })} />);
    const link = screen.getByRole('button', { name: 'Show brief' });
    expect(link).toHaveAttribute('aria-expanded', 'true');
    await user.click(link);
    expect(debateState.setEntryDisplayTier).toHaveBeenCalledWith('e1', undefined);
  });

  it('when the debate is on Full, cards read "Show brief", and clicking sets this card to Brief', async () => {
    const user = userEvent.setup();
    debateState.defaultDisplayTier = 'detailed';
    render(<StatementCard entry={makeEntry({ display_tier: undefined, content: words, summaries: structured })} />);
    await user.click(screen.getByRole('button', { name: 'Show brief' }));
    expect(debateState.setEntryDisplayTier).toHaveBeenCalledWith('e1', 'brief');
  });

  it('no link when there is nothing shorter to show, or off the Statement tab', () => {
    const first = render(<StatementCard entry={makeEntry({ display_tier: 'brief', content: 'One sentence only.' })} />);
    expect(screen.queryByRole('button', { name: /Read full statement|Show brief/ })).toBeNull();
    first.unmount();
    render(<StatementCard entry={makeEntry({ display_tier: 'why', content: words, summaries: structured })} />);
    expect(screen.queryByRole('button', { name: /Read full statement|Show brief/ })).toBeNull();
  });

  it('the old "... show full" control is gone', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'brief', content: LONG })} />);
    expect(screen.queryByText('... show full')).toBeNull();
  });
});

describe('§4 tabs say what is behind them', () => {
  const ref = (id: string) => ({ node_id: id, relevance: 'r' }) as unknown as TranscriptEntry['taxonomy_refs'][number];

  it('Statement / Why (N) / How, counting taxonomy and policy refs; one form at every width (t/1368)', () => {
    render(<StatementCard entry={makeEntry({ taxonomy_refs: [ref('acc-beliefs-001'), ref('acc-desires-002')], policy_refs: ['pol-001'] })} />);
    expect(screen.getAllByRole('radio').map(r => r.textContent)).toEqual(['Statement', 'Why (3)', 'How']);
    // The accessible name adds the word and still contains the visible text (WCAG 2.5.3).
    expect(screen.getAllByRole('radio')[1].getAttribute('aria-label')).toBe('Why (3) sources');
    expect(screen.getAllByRole('radio')[1].querySelector('.debate-mode-seg-count-wide, .debate-mode-seg-count-narrow')).toBeNull();
  });

  it('one source is singular in the name; none is a bare Why', () => {
    const first = render(<StatementCard entry={makeEntry({ taxonomy_refs: [ref('acc-beliefs-001')] })} />);
    expect(screen.getAllByRole('radio')[1].textContent).toBe('Why (1)');
    expect(screen.getAllByRole('radio')[1].getAttribute('aria-label')).toBe('Why (1) source');
    first.unmount();
    render(<StatementCard entry={makeEntry()} />);
    expect(screen.getAllByRole('radio')[1].textContent).toBe('Why');
    expect(screen.getAllByRole('radio')[1].hasAttribute('aria-label')).toBe(false);
  });
});

describe('§5 plain header', () => {
  it('reads "{Speaker} · {Kind}", with the ids in the title and the stmt- anchor kept', () => {
    debateState.activeDebate = { transcript: [], speaker_models: {}, argument_network: { nodes: [{ id: 'AN-1', source_entry_id: 'e1' }] } } as unknown as typeof debateState.activeDebate;
    const { container } = render(<StatementCard entry={makeEntry({ type: 'opening' })} statementId="S2" />);
    const kind = container.querySelector('.debate-statement-kind') as HTMLElement;
    expect(container.querySelector('.debate-statement-speaker')?.textContent).toBe('Accelerationist');
    expect(kind.textContent).toBe('· Opening statement');
    expect(kind.getAttribute('title')).toBe('Statement 2 · Opening statement · argument node ACC-AN-1'); // the entry's camp in front of the stored AN-1 (anLabel)
    expect(kind.id).toBe('stmt-S2');
    // t/1678: the statement label is the first item of the header (with a screen-reader 'Statement ' prefix); the argument-node id is still not visible text.
    const header = container.querySelector('.debate-statement-header') as HTMLElement;
    const label = container.querySelector('.stmt-label') as HTMLElement;
    expect(label.textContent).toBe('Statement S2');
    expect(label.querySelector('.stmt-label-sr')?.textContent).toBe('Statement ');
    expect(header.querySelector(':scope > .stmt-label, :scope > :first-child')).toBe(label);
    expect(header.textContent).not.toMatch(/AN-1/);
    debateState.activeDebate = { transcript: [], speaker_models: {} };
  });

  it.each([
    ['opening', 'Opening statement'], ['statement', 'Response'], ['question', 'Question'],
    ['intervention', 'Intervention'], ['reflection', 'Reflection'], ['answer', 'Answer'],
  ])('%s reads %s', (type, label) => {
    const { container } = render(<StatementCard entry={makeEntry({ type: type as TranscriptEntry['type'] })} />);
    expect(container.querySelector('.debate-statement-kind')?.textContent).toBe(`· ${label}`);
  });

  it('the Synthesis card keeps its eyebrow', () => {
    const { container } = render(<StatementCard entry={makeEntry({ type: 'concluding' })} statementId="S9" />);
    expect(container.querySelector('.concluding-eyebrow')?.textContent).toBe('Synthesis');
    expect(container.querySelector('.debate-statement-kind')).toBeNull();
  });
});

describe('§6 turn symbols (t/2465: buttons again)', () => {
  const metadata = { turn_symbols: [{ symbol: '🔁', tooltip: 'Swap the default.' }, { symbol: '📊', tooltip: 'Evidence decides.' }] };

  it('are buttons in the header named by the analogy', () => {
    const { container } = render(<StatementCard entry={makeEntry({ metadata })} />);
    expect(container.querySelectorAll('.debate-statement-header button.debate-turn-symbol')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Swap the default.' }).textContent).toContain('🔁');
  });

  it('a click opens a popover with the analogy, and does not toggle the card', async () => {
    const user = userEvent.setup();
    const { container } = render(<StatementCard entry={makeEntry({ metadata })} />);
    const before = container.innerHTML.length;
    const btn = screen.getByRole('button', { name: 'Swap the default.' });
    await user.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const pop = container.querySelector('.debate-turn-symbol-pop');
    expect(pop?.textContent).toContain('Swap the default.');
    expect(container.innerHTML.length).toBeGreaterThan(before);
  });

  it('opening a second symbol closes the first; Escape closes and returns focus', async () => {
    const user = userEvent.setup();
    const { container } = render(<StatementCard entry={makeEntry({ metadata })} />);
    const a = screen.getByRole('button', { name: 'Swap the default.' });
    const b = screen.getByRole('button', { name: 'Evidence decides.' });
    await user.click(a);
    await user.click(b);
    expect(a.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelectorAll('.debate-turn-symbol-pop')).toHaveLength(1);
    await user.keyboard('{Escape}');
    expect(container.querySelector('.debate-turn-symbol-pop')).toBeNull();
    expect(document.activeElement).toBe(b);
  });

  it('a popover wider than the room in its card is narrowed to the card and shifted left to stay inside it (t/2516)', async () => {
    const user = userEvent.setup();
    const ow = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(354);
    const box = (left: number, right: number) => ({ left, right, top: 285, bottom: 329, width: right - left, height: 44, x: left, y: 285, toJSON: () => ({}) });
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.classList.contains('debate-statement') ? box(95, 374) : box(247, 291);
    });
    try {
      const { container } = render(<StatementCard entry={makeEntry({ metadata })} />);
      await user.click(screen.getByRole('button', { name: 'Swap the default.' }));
      const pop = container.querySelector<HTMLElement>('.debate-turn-symbol-pop');
      // The card allows 103..366 = 263px: the popover is narrowed to 263 and its left edge moves from 247 to 103.
      expect(pop?.style.maxWidth).toBe('263px');
      expect(pop?.style.left).toBe('-144px');
    } finally { ow.mockRestore(); rect.mockRestore(); }
  });

  it('an outside click closes the popover', async () => {
    const user = userEvent.setup();
    const { container } = render(<StatementCard entry={makeEntry({ metadata })} />);
    await user.click(screen.getByRole('button', { name: 'Swap the default.' }));
    await user.click(document.body);
    expect(container.querySelector('.debate-turn-symbol-pop')).toBeNull();
  });

  it('a symbol with no tooltip text gets no button', () => {
    const { container } = render(<StatementCard entry={makeEntry({ metadata: { turn_symbols: [{ symbol: '🔁', tooltip: '' }] } })} />);
    expect(container.querySelector('.debate-turn-symbol')).toBeNull();
  });
});

describe('§7 tagline (as corrected in t/701#4)', () => {
  it('an old brief string loses its Tagline line entirely', () => {
    const summaries = { brief: 'The bench has not proved its payoff. Tagline: Decades of habit, little proof.', medium: 'm' };
    render(<StatementCard entry={makeEntry({ display_tier: 'brief', content: LONG, summaries })} />);
    expect(screen.getByTestId('markdown').textContent).toBe('The bench has not proved its payoff.');
  });

  it('Full text is not touched', () => {
    const content = 'A statement. Tagline: this stays as written.';
    render(<StatementCard entry={makeEntry({ display_tier: 'detailed', content })} />);
    expect(screen.getByTestId('markdown').textContent).toBe(content);
  });
});

describe('t/2516: the narrow header', () => {
  const metadata = { turn_symbols: [{ symbol: '🔁', tooltip: 'Swap the default.' }] };
  it('the kind label\'s leading separator carries a class the narrow-card rule hides, and stays out of the reading order', () => {
    const { container } = render(<StatementCard entry={makeEntry({ metadata })} />);
    const dot = container.querySelector('.debate-statement-kind-dot');
    expect(dot?.textContent).toBe('· ');
    expect(dot?.getAttribute('aria-hidden')).toBe('true');
  });
  it('a symbol button holds only its glyph: the hint card is not inside it', async () => {
    const user = userEvent.setup();
    const { container } = render(<StatementCard entry={makeEntry({ metadata })} />);
    const btn = container.querySelector('button.debate-turn-symbol') as HTMLElement;
    await user.hover(btn);
    expect(btn.textContent).toBe('🔁');
  });
});
