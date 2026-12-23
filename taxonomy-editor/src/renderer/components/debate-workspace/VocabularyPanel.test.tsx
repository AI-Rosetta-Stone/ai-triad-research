// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VocabTermCard, VocabTermsView } from './VocabularyPanel';
import type { VocabResolution } from '../../utils/vocabularyAnnotations';

// ── Mocks ────────────────────────────────────────────────────

const mockExtractLineageNames = vi.fn<[string], string[]>();
vi.mock('../../utils/lineageMatcher', () => ({
  extractLineageNames: (text: string) => mockExtractLineageNames(text),
}));

const mockGetLineageInfo = vi.fn<[string], { summary?: string } | undefined>();
const mockGetAllLineages = vi.fn<[], Record<string, { summary?: string }>>().mockReturnValue({});
vi.mock('../../data/lineageLookup', () => ({
  getLineageInfo: (name: string) => mockGetLineageInfo(name),
  getAllLineages: () => mockGetAllLineages(),
}));

const mockNavigateToLineage = vi.fn();
let mockVocabTerms: unknown[] | undefined = undefined;
let mockStdTerms: unknown[] | undefined = undefined;

vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: (selector: (s: { vocabularyTerms?: { colloquial?: unknown[]; standardized?: unknown[] } }) => unknown) =>
    selector({ vocabularyTerms: { colloquial: mockVocabTerms, standardized: mockStdTerms } }),
}));

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (selector: (s: { navigateToLineage: typeof mockNavigateToLineage }) => unknown) =>
    selector({ navigateToLineage: mockNavigateToLineage }),
}));

vi.mock('./utils', () => ({
  POV_COLOR_VAR: {
    accelerationist: 'var(--color-acc)',
    safetyist: 'var(--color-saf)',
    skeptic: 'var(--color-skp)',
    situations: 'var(--color-sit)',
  },
}));

// ── VocabTermCard ─────────────────────────────────────────────

describe('VocabTermCard', () => {
  beforeEach(() => {
    mockNavigateToLineage.mockReset();
  });

  it('renders the colloquial term', () => {
    renderWithTopic(
      <VocabTermCard
        open
        onToggle={vi.fn()}
        bare="AGI"
        navigateToLineage={mockNavigateToLineage}
      />,
    );
    expect(screen.getByText('AGI')).toBeInTheDocument();
  });

  it('renders resolution links when dict is provided', () => {
    const dict = {
      resolves_to: [
        { standardized_term: 'artificial_general_intelligence', when: 'in technical contexts', default_for_camp: undefined },
      ],
    };
    renderWithTopic(
      <VocabTermCard
        open
        onToggle={vi.fn()}
        bare="AGI"
        dict={dict}
        navigateToLineage={mockNavigateToLineage}
      />,
    );
    expect(screen.getByText('artificial_general_intelligence')).toBeInTheDocument();
    expect(screen.getByText('in technical contexts')).toBeInTheDocument();
  });

  it('renders display form from defLookup when available', () => {
    const dict = {
      resolves_to: [
        { standardized_term: 'agi', when: 'broadly', default_for_camp: undefined },
      ],
    };
    const defLookup = new Map([['agi', { display: 'Artificial General Intelligence', definition: 'A hypothetical AI...' }]]);
    renderWithTopic(
      <VocabTermCard
        open
        onToggle={vi.fn()}
        bare="AGI"
        dict={dict}
        defLookup={defLookup}
        navigateToLineage={mockNavigateToLineage}
      />,
    );
    expect(screen.getByText('Artificial General Intelligence')).toBeInTheDocument();
  });

  it('renders definition from defLookup when available', () => {
    const dict = {
      resolves_to: [
        { standardized_term: 'agi', when: 'broadly', default_for_camp: undefined },
      ],
    };
    const defLookup = new Map([['agi', { display: 'AGI', definition: 'A hypothetical AI system.' }]]);
    renderWithTopic(
      <VocabTermCard
        open
        onToggle={vi.fn()}
        bare="AGI"
        dict={dict}
        defLookup={defLookup}
        navigateToLineage={mockNavigateToLineage}
      />,
    );
    expect(screen.getByText('A hypothetical AI system.')).toBeInTheDocument();
  });

  it('renders default_for_camp label when provided', () => {
    const dict = {
      resolves_to: [
        { standardized_term: 'agi', when: 'broadly', default_for_camp: 'accelerationist' },
      ],
    };
    renderWithTopic(
      <VocabTermCard
        open
        onToggle={vi.fn()}
        bare="AGI"
        dict={dict}
        navigateToLineage={mockNavigateToLineage}
      />,
    );
    expect(screen.getByText('Accelerationist')).toBeInTheDocument();
  });

  it('calls navigateToLineage when a resolution link is clicked', async () => {
    const dict = {
      resolves_to: [
        { standardized_term: 'agi', when: 'broadly', default_for_camp: undefined },
      ],
    };
    renderWithTopic(
      <VocabTermCard
        open
        onToggle={vi.fn()}
        bare="AGI"
        dict={dict}
        navigateToLineage={mockNavigateToLineage}
      />,
    );
    await userEvent.click(screen.getByText('agi'));
    expect(mockNavigateToLineage).toHaveBeenCalledWith('agi');
  });

  it('renders fallback resolution link when dict is absent but resolved is provided', () => {
    renderWithTopic(
      <VocabTermCard
        open
        onToggle={vi.fn()}
        bare="alignment"
        resolved="ai_alignment"
        navigateToLineage={mockNavigateToLineage}
      />,
    );
    expect(screen.getByRole('link', { name: 'ai_alignment', hidden: true })).toBeInTheDocument();
  });

  it('calls navigateToLineage with the resolved term when fallback link is clicked', async () => {
    renderWithTopic(
      <VocabTermCard
        open
        onToggle={vi.fn()}
        bare="alignment"
        resolved="ai_alignment"
        navigateToLineage={mockNavigateToLineage}
      />,
    );
    await userEvent.click(screen.getByRole('link', { name: 'ai_alignment', hidden: true }));
    expect(mockNavigateToLineage).toHaveBeenCalledWith('ai_alignment');
  });

  it('renders ambiguous_when text when provided', () => {
    const dict = {
      resolves_to: [{ standardized_term: 'safety', when: 'broadly', default_for_camp: undefined }],
      ambiguous_when: ['discussing different risk models'],
    };
    renderWithTopic(
      <VocabTermCard
        open
        onToggle={vi.fn()}
        bare="safety"
        dict={dict}
        navigateToLineage={mockNavigateToLineage}
      />,
    );
    expect(screen.getByText(/discussing different risk models/)).toBeInTheDocument();
  });

  // t/38: quote -> this POV's view -> other POVs' views
  describe('own-POV and other-POV sections', () => {
    const dict = {
      resolves_to: [
        { standardized_term: 'deployment_competitive', when: 'market context', default_for_camp: 'accelerationist' },
        { standardized_term: 'deployment_staged', when: 'risk context', default_for_camp: 'safetyist' },
        { standardized_term: 'deployment_harm', when: 'impact context', default_for_camp: 'skeptic' },
        { standardized_term: 'deployment_generic', when: 'any context' },
      ],
    };
    const defLookup = new Map([
      ['deployment_competitive', { display: 'Competitive deployment', definition: 'Shipping to win the market.' }],
      ['deployment_staged', { display: 'Staged deployment', definition: 'Release in gated phases.' }],
      ['deployment_harm', { display: 'Harmful deployment', definition: 'Rollout that shifts costs onto the public.' }],
      ['deployment_generic', { display: 'Deployment', definition: 'Putting a system into use.' }],
    ]);

    function renderCard() {
      return renderWithTopic(
        <VocabTermCard
          open
          onToggle={vi.fn()}
          bare="deployment"
          dict={dict}
          resolved="deployment_competitive"
          defLookup={defLookup}
          navigateToLineage={mockNavigateToLineage}
          sourceSentence="Silence counts as non-deployment."
          speakerPov="accelerationist"
        />,
      );
    }

    it('puts the resolved sense under the speaker POV view with its definition', () => {
      const { container } = renderCard();
      const own = container.querySelector('.vocab-section-own') as HTMLElement;
      expect(own).not.toBeNull();
      expect(own.querySelector('.vocab-def-header .vocab-def-camp')?.textContent).toBe('Accelerationist');
      expect(within(own).getByText('Competitive deployment')).toBeInTheDocument();
      expect(within(own).getByText('Shipping to win the market.')).toBeInTheDocument();
      expect(within(own).queryByText('Staged deployment')).not.toBeInTheDocument();
    });

    it('lists every other sense under other POVs, labelled by POV, with definitions', () => {
      const { container } = renderCard();
      const other = container.querySelector('.vocab-section-other') as HTMLElement;
      expect(other.querySelector('.vocab-section-label')?.textContent).toBe('Other POVs\u2019 views');
      const groups = [...other.querySelectorAll('.vocab-pov-group')] as HTMLElement[];
      expect(groups.map(g => g.querySelector('.vocab-def-header .vocab-def-camp')?.textContent)).toEqual(['Safetyist', 'Skeptic', 'Other sense']);
      expect(within(groups[0]).getByText('Staged deployment')).toBeInTheDocument();
      expect(within(groups[0]).getByText('Release in gated phases.')).toBeInTheDocument();
      expect(within(groups[1]).getByText('Rollout that shifts costs onto the public.')).toBeInTheDocument();
      expect(within(groups[2]).getByText('Putting a system into use.')).toBeInTheDocument();
      expect(within(other).queryByText('Competitive deployment')).not.toBeInTheDocument();
    });

    it('renders the quote before the two sections', () => {
      const { container } = renderCard();
      const card = container.querySelector('.vocab-term-card') as HTMLElement;
      expect([...card.children].map(c => c.className)).toEqual(['vocab-term-toggle', 'vocab-term-details']);
      expect([...(card.firstElementChild as HTMLElement).children].map(c => c.className)).toEqual([
        'vocab-term-caret', 'vocab-term-name', 'vocab-source-sentence', 'vocab-term-summary',
      ]);
      expect([...(card.lastElementChild as HTMLElement).children].map(c => c.className)).toEqual([
        'vocab-section vocab-section-own',
        'vocab-section vocab-section-other',
      ]);
    });

    it('shows a missing definition visibly instead of collapsing to a raw ID', () => {
      renderWithTopic(
        <VocabTermCard
          open
          onToggle={vi.fn()}
          bare="risk"
          dict={{ resolves_to: [
            { standardized_term: 'risk_innovation', when: 'growth context', default_for_camp: 'accelerationist' },
            { standardized_term: 'risk_catastrophic', when: 'x-risk context', default_for_camp: 'safetyist' },
          ] }}
          resolved="risk_innovation"
          defLookup={new Map([['risk_catastrophic', { display: 'Catastrophic risk', definition: '' }]])}
          navigateToLineage={mockNavigateToLineage}
          speakerPov="accelerationist"
        />,
      );
      expect(screen.getByRole('link', { name: 'risk_innovation', hidden: true })).toBeInTheDocument();
      expect(screen.getAllByText('Catastrophic risk').length).toBeGreaterThan(0);
      expect(screen.getAllByText('No definition in the dictionary')).toHaveLength(2);
    });

    it('falls back to the resolved sense camp when no speaker POV is given', () => {
      const { container } = renderWithTopic(
        <VocabTermCard open onToggle={vi.fn()} bare="deployment" dict={dict} resolved="deployment_staged" defLookup={defLookup} navigateToLineage={mockNavigateToLineage} />,
      );
      const own = container.querySelector('.vocab-section-own') as HTMLElement;
      expect(own.querySelector('.vocab-def-header .vocab-def-camp')?.textContent).toBe('Safetyist');
    });
  });
});

// ── VocabTermsView ────────────────────────────────────────────

describe('VocabTermsView', () => {
  beforeEach(() => {
    mockVocabTerms = undefined;
    mockStdTerms = undefined;
    mockNavigateToLineage.mockReset();
  });

  it('renders singular "1 term resolved" for a single resolution', () => {
    const resolutions: VocabResolution[] = [
      { colloquial: 'AGI', canonical: 'artificial_general_intelligence', offset: 0 },
    ];
    renderWithTopic(<VocabTermsView resolutions={resolutions} />);
    expect(screen.getByText(/1 term resolved/)).toBeInTheDocument();
  });

  it('renders plural term count for multiple resolutions', () => {
    const resolutions: VocabResolution[] = [
      { colloquial: 'AGI', canonical: 'agi', offset: 0 },
      { colloquial: 'alignment', canonical: 'ai_alignment', offset: 10 },
    ];
    renderWithTopic(<VocabTermsView resolutions={resolutions} />);
    expect(screen.getByText(/2 terms resolved/)).toBeInTheDocument();
  });

  it('deduplicates resolutions with the same colloquial term', () => {
    const resolutions: VocabResolution[] = [
      { colloquial: 'AGI', canonical: 'agi', offset: 0 },
      { colloquial: 'AGI', canonical: 'agi', offset: 20 },
    ];
    renderWithTopic(<VocabTermsView resolutions={resolutions} />);
    expect(screen.getByText(/1 term resolved/)).toBeInTheDocument();
  });

  it('renders each unique term card', () => {
    const resolutions: VocabResolution[] = [
      { colloquial: 'AGI', canonical: 'agi', offset: 0 },
      { colloquial: 'alignment', canonical: 'ai_alignment', offset: 10 },
    ];
    renderWithTopic(<VocabTermsView resolutions={resolutions} />);
    expect(screen.getByText('AGI')).toBeInTheDocument();
    expect(screen.getByText('alignment')).toBeInTheDocument();
  });

  it('shows ambiguity count when ambiguities are provided', () => {
    const resolutions: VocabResolution[] = [
      { colloquial: 'safety', canonical: 'ai_safety', offset: 0 },
    ];
    const ambiguities = [{ colloquial: 'control', offset: 5 }];
    renderWithTopic(<VocabTermsView resolutions={resolutions} ambiguities={ambiguities} />);
    expect(screen.getByText(/1 ambiguous/)).toBeInTheDocument();
  });

  it('renders ambiguous term cards in the ambiguity section', () => {
    const resolutions: VocabResolution[] = [];
    const ambiguities = [
      { colloquial: 'control', offset: 5 },
      { colloquial: 'alignment', offset: 20 },
    ];
    renderWithTopic(<VocabTermsView resolutions={resolutions} ambiguities={ambiguities} />);
    expect(screen.getByText('control')).toBeInTheDocument();
    expect(screen.getByText('alignment')).toBeInTheDocument();
  });

  it('enriches terms from vocabTerms store when available', () => {
    mockVocabTerms = [
      {
        colloquial_term: 'AGI',
        resolves_to: [{ standardized_term: 'agi', when: 'broadly', default_for_camp: undefined }],
        translation_ambiguous_when: [],
      },
    ];
    const resolutions: VocabResolution[] = [
      { colloquial: 'AGI', canonical: 'agi', offset: 0 },
    ];
    renderWithTopic(<VocabTermsView resolutions={resolutions} />);
    // The dict data from vocabTerms should appear (standardized term link)
    expect(screen.getByRole('link', { name: 'agi', hidden: true })).toBeInTheDocument();
  });

  it('renders the quote and candidate senses for an ambiguous term (t/38)', () => {
    mockVocabTerms = [
      {
        colloquial_term: 'harm',
        resolves_to: [
          { standardized_term: 'harm_physical', when: 'injury', default_for_camp: 'safetyist' },
          { standardized_term: 'harm_economic', when: 'loss', default_for_camp: 'skeptic' },
        ],
      },
    ];
    mockStdTerms = [
      { canonical_form: 'harm_physical', display_form: 'Physical harm', definition: 'Bodily injury.' },
      { canonical_form: 'harm_economic', display_form: 'Economic harm', definition: 'Financial loss.' },
    ];
    const text = 'Courts enforce harm claims. A lasting harm slips past the audit stack. Care beats risk.';
    const { container } = renderWithTopic(
      <VocabTermsView
        resolutions={[]}
        ambiguities={[{ colloquial: 'harm', offset: text.indexOf('lasting harm') + 8 }]}
        statementText={text}
        speakerPov="accelerationist"
      />,
    );
    const block = container.querySelector('.vocab-ambiguous-block') as HTMLElement;
    // offset picks the second sentence, not the first that also contains "harm"
    expect(block.querySelector('.vocab-source-sentence')?.textContent).toContain('A lasting harm slips past the audit stack.');
    expect(within(block).getByText('Candidate senses')).toBeInTheDocument();
    expect(within(block).getByText('Physical harm')).toBeInTheDocument();
    expect(within(block).getByText('Bodily injury.')).toBeInTheDocument();
    expect(within(block).getByText('Economic harm')).toBeInTheDocument();
    expect(block.querySelector('.vocab-section-own')).toBeNull();
  });

  it('shows a readable no-senses line for an ambiguous term missing from the dictionary', () => {
    const text = 'A lasting harm slips past the audit stack.';
    const { container } = renderWithTopic(
      <VocabTermsView resolutions={[]} ambiguities={[{ colloquial: 'harm', offset: 10 }]} statementText={text} />,
    );
    const block = container.querySelector('.vocab-ambiguous-block') as HTMLElement;
    expect(block.querySelector('.vocab-source-sentence')?.textContent).toContain('A lasting harm');
    expect(within(block).getByText('No senses in the dictionary for this term')).toBeInTheDocument();
  });

  it('exposes each section as a labelled group', () => {
    mockVocabTerms = [
      { colloquial_term: 'AGI', resolves_to: [
        { standardized_term: 'agi', when: 'broadly', default_for_camp: 'safetyist' },
        { standardized_term: 'agi_market', when: 'products', default_for_camp: 'accelerationist' },
      ] },
    ];
    renderWithTopic(<VocabTermsView resolutions={[{ colloquial: 'AGI', canonical: 'agi', offset: 0 }]} speakerPov="safetyist" />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByRole('group', { name: 'Safetyist view' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Other POVs’ views' })).toBeInTheDocument();
    expect(screen.queryByText('No senses in the dictionary for this term')).not.toBeInTheDocument();
  });

  it('quotes the sentence at the offset after many paragraph breaks (t/46)', () => {
    // 15 paragraph breaks before an end-of-sentence term used to drift the offset into the next sentence.
    const text = Array.from({ length: 15 }, (_, i) => `Point ${i} stands.`).join('\n\n')
      + '\n\nWe fear rapid deployment.\n\nRegulators lag behind.';
    const { container } = renderWithTopic(
      <VocabTermsView
        resolutions={[{ colloquial: 'deployment', canonical: 'deployment_competitive', offset: text.indexOf('deployment') + 'deployment'.length - 1 }]}
        statementText={text}
      />,
    );
    expect(container.querySelector('.vocab-source-sentence')?.textContent).toBe('\u201cWe fear rapid deployment.\u201d');
  });

  it('picks the occurrence at the offset when an earlier sentence also uses the term (t/46)', () => {
    const text = 'Harm is real.\n\nPoint one stands.\n\nPoint two stands.\n\nA lasting harm slips past.';
    const { container } = renderWithTopic(
      <VocabTermsView resolutions={[]} ambiguities={[{ colloquial: 'harm', offset: text.lastIndexOf('harm') }]} statementText={text} />,
    );
    expect(container.querySelector('.vocab-ambiguous-block .vocab-source-sentence')?.textContent).toContain('A lasting harm slips past.');
  });

  it('passes the speaker POV to resolved term cards', () => {
    mockVocabTerms = [
      { colloquial_term: 'AGI', resolves_to: [{ standardized_term: 'agi', when: 'broadly', default_for_camp: 'safetyist' }] },
    ];
    const { container } = renderWithTopic(
      <VocabTermsView resolutions={[{ colloquial: 'AGI', canonical: 'agi', offset: 0 }]} speakerPov="skeptic" />,
    );
    expect(container.querySelector('.vocab-section-own .vocab-def-header .vocab-def-camp')?.textContent).toBe('Skeptic');
  });
});

// ── t/1317: every term starts closed; the row is one disclosure button ──
describe('VocabTermsView collapse (t/1317)', () => {
  const resolutions: VocabResolution[] = [
    { colloquial: 'AGI', canonical: 'agi', offset: 0 },
    { colloquial: 'risk', canonical: 'risk_x', offset: 10 },
  ];
  beforeEach(() => {
    mockVocabTerms = [
      { colloquial_term: 'AGI', resolves_to: [
        { standardized_term: 'agi', when: 'broadly', default_for_camp: 'safetyist' },
        { standardized_term: 'agi_market', when: 'products', default_for_camp: 'accelerationist' },
      ], translation_ambiguous_when: ['hype talk'] },
      { colloquial_term: 'risk', resolves_to: [{ standardized_term: 'risk_x', when: 'always', default_for_camp: 'safetyist' }] },
    ];
    mockStdTerms = [{ canonical_form: 'agi', display_form: 'Artificial general intelligence', definition: 'Human-level AI.' }];
  });

  it('starts every term closed: the toggle says aria-expanded false, the details are hidden', () => {
    const { container } = renderWithTopic(<VocabTermsView resolutions={resolutions} statementText="AGI is near. Every risk counts." speakerPov="safetyist" />);
    const toggles = [...container.querySelectorAll('.vocab-term-toggle')];
    expect(toggles).toHaveLength(2);
    for (const t of toggles) expect(t.getAttribute('aria-expanded')).toBe('false');
    for (const d of container.querySelectorAll('.vocab-term-details')) expect((d as HTMLElement).hidden).toBe(true);
    expect(screen.queryByRole('group', { name: 'Safetyist view' })).toBeNull();
  });

  it('a closed row names the term, shows its sentence and a one-line summary with the chip, other views and ambiguity', () => {
    const { container } = renderWithTopic(<VocabTermsView resolutions={resolutions} statementText="AGI is near. Every risk counts." speakerPov="safetyist" />);
    const first = container.querySelector('.vocab-term-toggle') as HTMLElement;
    expect(first.querySelector('.vocab-term-name')?.textContent).toBe('AGI');
    expect(first.querySelector('.vocab-source-sentence')?.textContent).toContain('AGI is near.');
    expect(first.querySelector('.vocab-term-chip')?.textContent).toBe('Artificial general intelligence');
    expect(first.querySelector('.vocab-term-summary')?.textContent).toBe('Artificial general intelligence+ 1 other view · ambiguity noted');
    expect(screen.getByRole('button', { name: /^AGI/ }).getAttribute('aria-controls')).toBe(container.querySelector('.vocab-term-details')?.id);
  });

  it('pressing a row opens only that term; pressing again closes it; the others stay as they were', () => {
    const { container } = renderWithTopic(<VocabTermsView resolutions={resolutions} speakerPov="safetyist" />);
    const [a, b] = [...container.querySelectorAll('.vocab-term-toggle')] as HTMLElement[];
    fireEvent.click(a);
    expect(a.getAttribute('aria-expanded')).toBe('true');
    expect(b.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(b);
    expect(a.getAttribute('aria-expanded')).toBe('true');
    expect(b.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(a);
    expect(a.getAttribute('aria-expanded')).toBe('false');
    expect(b.getAttribute('aria-expanded')).toBe('true');
  });

  it('Expand all opens every term and then reads Collapse all; it reads Expand all again once any is closed', () => {
    const { container } = renderWithTopic(<VocabTermsView resolutions={resolutions} speakerPov="safetyist" />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    for (const t of container.querySelectorAll('.vocab-term-toggle')) expect(t.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(container.querySelector('.vocab-term-toggle') as HTMLElement);
    expect(screen.getByRole('button', { name: 'Expand all' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    for (const t of container.querySelectorAll('.vocab-term-toggle')) expect(t.getAttribute('aria-expanded')).toBe('false');
  });

  it('the toggle shares the header line with the count', () => {
    const { container } = renderWithTopic(<VocabTermsView resolutions={resolutions} />);
    const head = container.querySelector('.vocab-count') as HTMLElement;
    expect(head.textContent).toContain('2 terms resolved');
    expect(head.querySelector('.vocab-expand-all')?.textContent).toBe('Expand all');
  });

  it('t/2480: the spec is one DocLink on its own line under the count, no emoji', () => {
    const { container } = renderWithTopic(<VocabTermsView resolutions={resolutions} />);
    const link = container.querySelector('.vocab-spec-link a') as HTMLAnchorElement;
    expect(link.textContent).toContain('Taxonomy vocabulary system (technical)');
    expect(link.getAttribute('href')).toMatch(/\/blob\/main\/docs\/taxonomy-vocabulary-system-spec\.md$/);
    expect(link.hasAttribute('data-theory-link')).toBe(true);
    expect(link.textContent).not.toContain('🔖');
    expect(container.querySelector('.vocab-count')?.contains(link)).toBe(false);
  });
});
