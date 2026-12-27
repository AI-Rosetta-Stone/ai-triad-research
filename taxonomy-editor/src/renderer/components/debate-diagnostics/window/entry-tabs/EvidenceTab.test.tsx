// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, act, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../../../topic/testing';
import { EvidenceTab } from './EvidenceTab';
import { resetSourceCardCache } from '../../../debate-workspace/SourceCardDetails';
import type { EvidenceTabProps } from './EvidenceTab';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@lib/debate/types', async (importOriginal) => {
  const original = await importOriginal<typeof import('@lib/debate/types')>();
  return {
    ...original,
    POVER_INFO: {
      accelerationist: { label: 'Accelerationist', pov: 'accelerationist', color: 'var(--color-acc)' },
      safetyist:       { label: 'Safetyist', pov: 'safetyist', color: 'var(--color-saf)' },
      skeptic:         { label: 'Skeptic', pov: 'skeptic', color: 'var(--color-skp)' },
    },
  };
});
vi.mock('@lib/debate/soul-docs/accelerationist.soul.json', () => ({ default: { label: 'Accelerationist' } }));
vi.mock('@lib/debate/soul-docs/safetyist.soul.json',       () => ({ default: { label: 'Safetyist' } }));
vi.mock('@lib/debate/soul-docs/skeptic.soul.json',         () => ({ default: { label: 'Skeptic' } }));
const getSourceCard = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({
  api: {
    getSourceCard,
    clipboardWriteText: vi.fn().mockResolvedValue(undefined),
    openExternal: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('@lib/debate/qbaf', () => ({
  computeQbafStrengths: vi.fn().mockReturnValue([]),
}));
vi.mock('../../../utils/qbafExplain', () => ({
  explainNodeStrength: vi.fn().mockReturnValue(''),
}));

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

function makeEntry(overrides: Partial<EvidenceTabProps['entry']> = {}): EvidenceTabProps['entry'] {
  return {
    id: 'e1',
    type: 'statement',
    speaker: 'accelerationist',
    content: 'Test content',
    metadata: {},
    taxonomy_refs: [],
    policy_refs: [],
    ...overrides,
  };
}

function makeProps(overrides: Partial<EvidenceTabProps> = {}): EvidenceTabProps {
  return {
    entry: makeEntry(),
    diag: undefined,
    an: undefined,
    searchQuery: '',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('EvidenceTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders without crash when diag is undefined', () => {
    expect(() => {
      render(<EvidenceTab {...makeProps()} />);
    }).not.toThrow();
  });

  it('shows opening statement message when entry.type is opening', () => {
    render(
      <EvidenceTab
        {...makeProps({
          entry: makeEntry({ type: 'opening' }),
          diag: undefined,
        })}
      />,
    );
    expect(
      screen.getByText(/Evidence retrieval does not run for opening statements/),
    ).toBeInTheDocument();
  });

  it('shows no evidence data message for non-opening when no evidence stage and no extraction trace', () => {
    render(
      <EvidenceTab
        {...makeProps({
          entry: makeEntry({ type: 'statement' }),
          diag: undefined,
        })}
      />,
    );
    expect(
      screen.getByText(/No evidence data available for this turn/),
    ).toBeInTheDocument();
  });

  it('renders evidence facts when evidence stage has work_product with facts', () => {
    render(
      <EvidenceTab
        {...makeProps({
          diag: {
            stage_diagnostics: [
              {
                stage: 'evidence',
                model: 'gemini-1.5-pro',
                response_time_ms: 1200,
                work_product: {
                  facts: [
                    {
                      claim: 'AI systems have improved rapidly since 2020.',
                      claim_label: 'Rapid improvement',
                      doc_id: 'lecun-2022',
                      specificity: 'precise',
                      temporal_bound: '2020-2022',
                      linked_taxonomy_nodes: ['acc-B-001'],
                    },
                  ],
                  keyPoints: [],
                  nodesCovered: ['acc-B-001'],
                  totalCandidates: 5,
                },
              },
            ],
          } as any,
        })}
      />,
    );
    // Summary section heading
    expect(screen.getByText('Source Evidence Retrieved')).toBeInTheDocument();
    // Facts section heading
    expect(screen.getByText(/Source Facts \(1\)/)).toBeInTheDocument();
    // Fact content
    expect(screen.getByText('AI systems have improved rapidly since 2020.')).toBeInTheDocument();
    // Doc ID link
    expect(screen.getByText('lecun-2022')).toBeInTheDocument();
  });

  // t/1228 (t/1222): a key point's verbatim is a string or an array of spans; both go through formatVerbatimDisplay.
  it.each([
    ['a string', 'one span', '“one span”'],
    ['an array', ['first span', 'second span'], '“first span” ... “second span”'],
  ])('renders a key point verbatim given %s', (_label, verbatim, expected) => {
    const { container } = render(
      <EvidenceTab
        {...makeProps({
          diag: {
            stage_diagnostics: [
              {
                stage: 'evidence',
                model: 'gemini-1.5-pro',
                response_time_ms: 1,
                work_product: {
                  facts: [],
                  keyPoints: [{ stance: 'for', point: 'A point', doc_id: 'doc-1', pov: 'acc', verbatim }],
                  nodesCovered: [],
                  totalCandidates: 1,
                },
              },
            ],
          } as any,
        })}
      />,
    );
    expect(container.querySelector('.evid-verbatim')?.textContent).toBe(expected);
  });

  it('omits the verbatim block for an empty array', () => {
    const { container } = render(
      <EvidenceTab
        {...makeProps({
          diag: {
            stage_diagnostics: [
              {
                stage: 'evidence',
                model: 'gemini-1.5-pro',
                response_time_ms: 1,
                work_product: {
                  facts: [],
                  keyPoints: [{ stance: 'for', point: 'A point', doc_id: 'doc-1', pov: 'acc', verbatim: [] }],
                  nodesCovered: [],
                  totalCandidates: 1,
                },
              },
            ],
          } as any,
        })}
      />,
    );
    expect(screen.getByText('A point')).toBeInTheDocument();
    expect(container.querySelector('.evid-verbatim')).toBeNull();
  });

  // t/1276 (Design p/86#8): the meta row wraps between items, never inside a model name or node id.
  it('meta row keeps the model, duration, each node id and the candidate note unbroken, text unchanged', () => {
    const { container } = render(
      <EvidenceTab
        {...makeProps({
          diag: {
            stage_diagnostics: [
              {
                stage: 'evidence',
                model: 'gemini-1.5-pro',
                response_time_ms: 1200,
                work_product: { facts: [], keyPoints: [], nodesCovered: ['acc-B-001', 'saf-B-002'], totalCandidates: 2 },
              },
            ],
          } as any,
        })}
      />,
    );
    const row = container.querySelector('.evid-meta-row') as HTMLElement;
    expect(row.textContent).toBe('gemini-1.5-pro1.2sNodes covered: acc-B-001, saf-B-002(2 candidates screened)');
    const unbroken = Array.from(row.querySelectorAll('.evid-nowrap')).map(n => n.textContent);
    expect(unbroken).toEqual(['gemini-1.5-pro', '1.2s', 'Nodes covered:', 'acc-B-001,', 'saf-B-002', '(2 candidates screened)']);
  });

  it('renders extraction funnel when extraction_trace has candidates', () => {
    render(
      <EvidenceTab
        {...makeProps({
          diag: {
            extraction_trace: {
              candidates_proposed: 8,
              candidates_accepted: 5,
              candidates_rejected: 3,
              rejection_reasons: { low_overlap: 2, duplicate_claim: 1 },
              an_node_count_before: 10,
              an_node_count_after: 15,
              an_nodes_added_ids: ['acc-B-001', 'acc-B-002'],
            },
          } as any,
        })}
      />,
    );
    expect(screen.getByText('Extraction Funnel')).toBeInTheDocument();
    expect(screen.getByText('AN Delta')).toBeInTheDocument();
  });
});

describe('EvidenceTab — a quoted document carries its stored link (t/3538)', () => {
  const props = (resolved_url: string | null | undefined) => makeProps({
    diag: {
      stage_diagnostics: [{
        stage: 'evidence', model: 'm', response_time_ms: 1, raw_response: '',
        work_product: {
          keyPoints: [{ stance: 'for', point: 'A point', doc_id: 'doc-1', pov: 'acc' }],
          ...(resolved_url === undefined ? {} : { citation_pipeline: [
            { doc_id: 'doc-1', resolved_title: 'Doc one', resolved_url, url_type: 'direct', provenance_label: null, cited: false, match_type: null, linkified: false },
          ] }),
        },
      }],
    } as unknown as EvidenceTabProps['diag'],
  });
  // The pipeline table has its own link for the same document; look at the key point's.
  const keyPointLink = () => screen.queryByTitle('Open source: doc-1');
  const card = (url: string | null) => ({ available: true, id: 'doc-1', title: 'Doc one', authors: [], date_published: null, url, source_type: null, one_liner: null });
  const NONE = 'No source link stored';

  beforeEach(() => {
    resetSourceCardCache();
    getSourceCard.mockReset().mockResolvedValue({ available: false });
  });

  it('links the address recorded with the turn, without asking the source card', () => {
    render(<EvidenceTab {...props('https://example.org/paper')} />);
    expect(keyPointLink()).toHaveAttribute('href', 'https://example.org/paper');
    expect(getSourceCard).not.toHaveBeenCalled();
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();
  });

  it.each([
    ['no pipeline entry', undefined],
    ['no stored address', null],
    ['only a search page', 'https://scholar.google.com/scholar?q=doc'],
  ])("links the source card's address when the turn has %s", async (_why, url) => {
    getSourceCard.mockResolvedValue(card('https://example.org/from-card'));
    render(<EvidenceTab {...props(url)} />);
    expect(await screen.findByTitle('Open source: doc-1')).toHaveAttribute('href', 'https://example.org/from-card');
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();
  });

  it.each([
    ['there is no card', { available: false }],
    ['the card has no address', card(null)],
    ['the card has a non-web address', card('javascript:alert(1)')],
  ])('says none is stored when %s', async (_why, answer) => {
    getSourceCard.mockResolvedValue(answer);
    render(<EvidenceTab {...props(undefined)} />);
    expect(screen.queryByText(NONE)).not.toBeInTheDocument(); // not before the card has answered
    expect(await screen.findByText(NONE)).toBeInTheDocument();
    expect(keyPointLink()).not.toBeInTheDocument();
  });

  it('says nothing about a link when the card cannot be read', async () => {
    getSourceCard.mockRejectedValue(new Error('offline'));
    render(<EvidenceTab {...props(undefined)} />);
    await waitFor(() => expect(getSourceCard).toHaveBeenCalledWith('doc-1'));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();
    expect(keyPointLink()).not.toBeInTheDocument();
    expect(screen.getAllByText('doc-1').length).toBeGreaterThan(0);
  });
});
