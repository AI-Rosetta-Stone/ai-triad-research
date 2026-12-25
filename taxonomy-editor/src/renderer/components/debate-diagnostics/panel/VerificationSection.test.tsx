// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../../topic/testing';
import userEvent from '@testing-library/user-event';
import { VerificationSection } from './VerificationSection';
import { UNSEARCHED_AUTO_TEXT, NO_RECORDED_SOURCES_TEXT } from '../../debate-workspace/GroundingNotice';
import type { VerificationSectionProps } from './VerificationSection';
import type { ArgumentNetworkNode } from '../../../types/debate';

// ── Mock @bridge (used transitively by helpers.tsx) ──────────────────────────
vi.mock('@bridge', () => ({
  api: { clipboardWriteText: vi.fn() },
}));

// ── Mock helpers (CollapsibleSection) ────────────────────────────────────────
vi.mock('./helpers', () => ({
  CollapsibleSection: ({
    title,
    children,
  }: {
    title: string;
    children: React.ReactNode;
    defaultOpen?: boolean;
  }) => (
    <div data-testid="collapsible">
      <div data-testid="collapsible-title">{title}</div>
      <div>{children}</div>
    </div>
  ),
  speakerLabel: (speaker: string) => speaker,
}));

// ── Helpers ──────────────────────────────────────────────────────────────────

type TranscriptEntry = VerificationSectionProps['transcript'][number];

function makeFactCheck(
  verdict: string,
  checkedText: string,
  opts: {
    explanation?: string;
    isAuto?: boolean;
    webSearchUsed?: boolean;
    webSearchQueries?: string[];
    webSearchCitations?: Array<{ url?: string; title?: string }>;
    targetAnId?: string;
    discrepancy?: unknown;
  } = {},
): TranscriptEntry {
  return {
    type: 'fact-check',
    content: '',
    metadata: {
      fact_check: {
        verdict,
        checked_text: checkedText,
        explanation: opts.explanation ?? `Explanation for ${checkedText}`,
        target_an_id: opts.targetAnId ?? (opts.isAuto ? 'acc-B-001' : undefined),
        web_search_used: opts.webSearchUsed ?? false,
        web_search_queries: opts.webSearchQueries ?? [],
        web_search_citations: opts.webSearchCitations ?? [{ title: 'Default source' }],
        ...(opts.discrepancy !== undefined ? { discrepancy: opts.discrepancy } : {}),
      },
    },
  };
}

const MAGNITUDE_MINOR = {
  dimension: 'magnitude',
  claimed: '12 states',
  actual: '10 states',
  source: 'conflict-042',
  severity: 'minor',
} as const;

function makePreciseBelief(
  id: string,
  verificationStatus?: ArgumentNetworkNode['verification_status'],
): ArgumentNetworkNode {
  return {
    id,
    text: `Precise belief ${id}`,
    speaker: 'accelerationist',
    source_entry_id: `entry-${id}`,
    taxonomy_refs: [],
    turn_number: 1,
    bdi_category: 'belief',
    specificity: 'precise',
    verification_status: verificationStatus,
  };
}

const NO_AN_NODES: ArgumentNetworkNode[] = [];

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('VerificationSection — hidden when empty', () => {
  it('renders nothing when transcript has no fact-checks and no precise beliefs', () => {
    const { container } = render(
      <VerificationSection transcript={[]} anNodes={NO_AN_NODES} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders nothing when transcript entries are non-fact-check types', () => {
    const transcript: TranscriptEntry[] = [
      { type: 'message', content: 'Hello' },
      { type: 'system', content: 'Debate started' },
    ];
    const { container } = render(
      <VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />,
    );
    expect(container.firstChild).toBeNull();
  });
});

describe('VerificationSection — renders when data is present', () => {
  it('renders the section title', () => {
    const transcript = [makeFactCheck('supported', 'AI is advancing rapidly')];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByTestId('collapsible-title')).toHaveTextContent('Fact-Check Verification');
  });

  it('shows total check count', () => {
    const transcript = [
      makeFactCheck('supported', 'claim 1'),
      makeFactCheck('disputed', 'claim 2'),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByText(/Total checks:/)).toBeInTheDocument();
    expect(screen.getByText(/2 \(0 auto, 2 user\)/)).toBeInTheDocument();
  });

  it('counts auto and user checks separately', () => {
    const transcript = [
      makeFactCheck('supported', 'auto claim', { isAuto: true, targetAnId: 'acc-B-001' }),
      makeFactCheck('supported', 'user claim'),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    // "2 (1 auto, 1 user)"
    expect(screen.getByText(/1 auto, 1 user/)).toBeInTheDocument();
  });
});

describe('VerificationSection — verdict badges', () => {
  it('renders a verdict badge for each unique verdict', () => {
    const transcript = [
      makeFactCheck('supported', 'claim A'),
      makeFactCheck('disputed', 'claim B'),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    // Both verdicts should appear in the badge row
    const supportedBadge = screen.getAllByText(/supported/);
    expect(supportedBadge.length).toBeGreaterThanOrEqual(1);
    const disputedBadge = screen.getAllByText(/disputed/);
    expect(disputedBadge.length).toBeGreaterThanOrEqual(1);
  });

  it('applies pass verdict class to "supported" verdict badge', () => {
    const transcript = [makeFactCheck('supported', 'a supported claim')];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    const badges = screen.getAllByText(/supported/);
    const passBadge = badges.find(
      el => (el as HTMLElement).classList?.contains('verdict-chip--pass'),
    );
    expect(passBadge).toBeDefined();
  });

  it('applies fail verdict class to "disputed" verdict badge', () => {
    const transcript = [makeFactCheck('disputed', 'a disputed claim')];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    const badges = screen.getAllByText(/disputed/);
    const failBadge = badges.find(
      el => (el as HTMLElement).classList?.contains('verdict-chip--fail'),
    );
    expect(failBadge).toBeDefined();
  });

  it('applies flag verdict class to "unverifiable" verdict badge', () => {
    const transcript = [makeFactCheck('unverifiable', 'an unverifiable claim')];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    const badges = screen.getAllByText(/unverifiable/);
    const flagBadge = badges.find(
      el => (el as HTMLElement).classList?.contains('verdict-chip--flag'),
    );
    expect(flagBadge).toBeDefined();
  });

  it('applies flag verdict class to "pending" verdict badge', () => {
    const transcript = [makeFactCheck('pending', 'a pending claim')];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    const badges = screen.getAllByText(/pending/);
    const flagBadge = badges.find(
      el => (el as HTMLElement).classList?.contains('verdict-chip--flag'),
    );
    expect(flagBadge).toBeDefined();
  });
});

describe('VerificationSection — partially_accurate must not fold into a clean pass (t/1717)', () => {
  it('maps "partially_accurate" to the distinct caveat bin, NOT pass', () => {
    const transcript = [makeFactCheck('partially_accurate', 'a partially accurate claim')];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    const badges = screen.getAllByText(/partially_accurate/);
    const caveatBadge = badges.find(
      el => (el as HTMLElement).classList?.contains('verdict-chip--caveat'),
    );
    expect(caveatBadge).toBeDefined();
    // Explicitly NOT a pass (the whole point of the taxonomy change).
    const passBadge = badges.find(
      el => (el as HTMLElement).classList?.contains('verdict-chip--pass'),
    );
    expect(passBadge).toBeUndefined();
  });

  it('renders a partially_accurate badge in the verdict row', () => {
    const transcript = [
      makeFactCheck('supported', 'clean claim'),
      makeFactCheck('partially_accurate', 'imprecise claim'),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getAllByText(/partially_accurate/).length).toBeGreaterThanOrEqual(1);
  });

  it('surfaces severity distinctly in the collapsed detail header when a discrepancy is present', () => {
    const transcript = [
      makeFactCheck('partially_accurate', 'twelve states claim', { discrepancy: MAGNITUDE_MINOR }),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    // MINOR severity tag visible without expanding.
    expect(screen.getByText('MINOR')).toBeInTheDocument();
  });

  it('shows the full discrepancy (dimension, claimed→actual, source) in the expanded row', async () => {
    const transcript = [
      makeFactCheck('partially_accurate', 'twelve states claim', { discrepancy: MAGNITUDE_MINOR }),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    await userEvent.click(screen.getByText('twelve states claim'));
    expect(screen.getByText(/magnitude/i)).toBeInTheDocument();
    expect(screen.getByText(/12 states/)).toBeInTheDocument();
    expect(screen.getByText(/10 states/)).toBeInTheDocument();
    expect(screen.getByText(/conflict-042/)).toBeInTheDocument();
  });

  it('renders a MAJOR severity tag for a major discrepancy', () => {
    const transcript = [
      makeFactCheck('partially_accurate', 'major-error claim', {
        discrepancy: { ...MAGNITUDE_MINOR, severity: 'major' },
      }),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByText('MAJOR')).toBeInTheDocument();
  });

  it('ignores a malformed discrepancy (missing source) — no severity tag, no crash', () => {
    const transcript = [
      makeFactCheck('partially_accurate', 'no-source claim', {
        discrepancy: { dimension: 'magnitude', claimed: '12', actual: '10', severity: 'minor' },
      }),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.queryByText('MINOR')).not.toBeInTheDocument();
    // The verdict badge still renders in its caveat bin.
    const badges = screen.getAllByText(/partially_accurate/);
    expect(badges.find(el => (el as HTMLElement).classList?.contains('verdict-chip--caveat'))).toBeDefined();
  });
});

describe('VerificationSection — detail rows', () => {
  it('renders each fact-check as a clickable row', () => {
    const transcript = [
      makeFactCheck('supported', 'claim one'),
      makeFactCheck('disputed', 'claim two'),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByText('claim one')).toBeInTheDocument();
    expect(screen.getByText('claim two')).toBeInTheDocument();
  });

  it('displays full checked text without truncation', () => {
    const longText = 'A'.repeat(200);
    const transcript = [makeFactCheck('supported', longText)];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByText(longText)).toBeInTheDocument();
  });

  it('shows "auto" label for auto fact-checks', () => {
    const transcript = [makeFactCheck('supported', 'auto checked', { isAuto: true, targetAnId: 'acc-B-001' })];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByText('auto')).toBeInTheDocument();
  });

  it('shows "user" label for user fact-checks', () => {
    const transcript = [makeFactCheck('supported', 'user checked')];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByText('user')).toBeInTheDocument();
  });

  it('shows "· web" suffix when webSearchUsed is true', () => {
    const transcript = [makeFactCheck('supported', 'web claim', { webSearchUsed: true })];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByText(/· web/)).toBeInTheDocument();
  });
});

describe('VerificationSection — expand detail row', () => {
  it('does not show explanation before row is clicked', () => {
    const explanation = 'This is the detailed explanation';
    const transcript = [makeFactCheck('supported', 'some claim', { explanation })];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.queryByText(explanation)).not.toBeInTheDocument();
  });

  it('shows explanation after row is clicked', async () => {
    const explanation = 'This is the detailed explanation';
    const transcript = [makeFactCheck('supported', 'some claim', { explanation })];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    await userEvent.click(screen.getByText('some claim'));
    expect(screen.getByText(explanation)).toBeInTheDocument();
  });

  it('collapses an open row when clicked again', async () => {
    const explanation = 'Detailed explanation text';
    const transcript = [makeFactCheck('supported', 'some claim', { explanation })];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    await userEvent.click(screen.getByText('some claim'));
    expect(screen.getByText(explanation)).toBeInTheDocument();
    await userEvent.click(screen.getByText('some claim'));
    expect(screen.queryByText(explanation)).not.toBeInTheDocument();
  });

  it('shows target AN node id in expanded row when targetAnId is set', async () => {
    const transcript = [
      makeFactCheck('supported', 'auto claim', { isAuto: true, targetAnId: 'acc-B-007' }),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    await userEvent.click(screen.getByText('auto claim'));
    expect(screen.getByText(/acc-B-007/)).toBeInTheDocument();
  });

  it('shows web search queries in expanded row when provided', async () => {
    const transcript = [
      makeFactCheck('supported', 'web claim', {
        webSearchUsed: true,
        webSearchQueries: ['query one', 'query two'],
      }),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    await userEvent.click(screen.getByText('web claim'));
    expect(screen.getByText(/query one/)).toBeInTheDocument();
  });

  it('shows citations in expanded row when provided', async () => {
    const transcript = [
      makeFactCheck('supported', 'cited claim', {
        webSearchUsed: true,
        webSearchCitations: [{ title: 'Nature Article', url: 'https://example.com/1' }],
      }),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    await userEvent.click(screen.getByText('cited claim'));
    expect(screen.getByText('Nature Article')).toBeInTheDocument();
  });
});

describe('VerificationSection — precise-belief coverage', () => {
  it('shows coverage bar when precise beliefs exist', () => {
    const belief = makePreciseBelief('acc-B-001', 'supported');
    const transcript = [makeFactCheck('supported', 'some claim')];
    render(<VerificationSection transcript={transcript} anNodes={[belief]} />);
    expect(screen.getByText(/Precise-belief coverage:/)).toBeInTheDocument();
    expect(screen.getByText(/1 \/ 1/)).toBeInTheDocument();
  });

  it('counts only non-pending verifications as verified', () => {
    const verified = makePreciseBelief('acc-B-001', 'supported');
    const pending  = makePreciseBelief('acc-B-002', 'pending');
    const unset    = makePreciseBelief('acc-B-003', undefined);
    const transcript = [makeFactCheck('supported', 'claim')];
    render(
      <VerificationSection transcript={transcript} anNodes={[verified, pending, unset]} />,
    );
    // 1 verified out of 3 precise beliefs
    expect(screen.getByText(/1 \/ 3/)).toBeInTheDocument();
  });

  it('shows "No fact-checks recorded" message when precise beliefs exist but no checks', () => {
    const belief = makePreciseBelief('acc-B-001');
    render(<VerificationSection transcript={[]} anNodes={[belief]} />);
    expect(screen.getByText(/No fact-checks recorded yet/)).toBeInTheDocument();
  });

  it('does not show coverage bar when no precise beliefs exist', () => {
    const transcript = [makeFactCheck('supported', 'some claim')];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.queryByText(/Precise-belief coverage:/)).not.toBeInTheDocument();
  });
});

describe('parseFactCheckMeta — field extraction (via rendered output)', () => {
  it('extracts verdict from nested fact_check key', () => {
    // metadata.fact_check.verdict path
    const entry: TranscriptEntry = {
      type: 'fact-check',
      content: '',
      metadata: {
        fact_check: { verdict: 'supported', checked_text: 'nested claim', explanation: 'ok' },
      },
    };
    render(<VerificationSection transcript={[entry]} anNodes={NO_AN_NODES} />);
    // "supported" verdict badge should appear
    expect(screen.getAllByText(/supported/).length).toBeGreaterThanOrEqual(1);
  });

  it('extracts verdict from flat metadata when fact_check key is absent', () => {
    // metadata itself is the fact_check object (flat path)
    const entry: TranscriptEntry = {
      type: 'fact-check',
      content: '',
      metadata: { verdict: 'false', checked_text: 'flat claim', explanation: 'nope' },
    };
    render(<VerificationSection transcript={[entry]} anNodes={NO_AN_NODES} />);
    expect(screen.getAllByText(/false/).length).toBeGreaterThanOrEqual(1);
  });

  it('defaults to "unknown" verdict when neither verdict path is present', () => {
    const entry: TranscriptEntry = {
      type: 'fact-check',
      content: '',
      metadata: {},
    };
    render(<VerificationSection transcript={[entry]} anNodes={NO_AN_NODES} />);
    expect(screen.getAllByText(/unknown/).length).toBeGreaterThanOrEqual(1);
  });

  it('sets isAuto=true when target_an_id is present', () => {
    const transcript = [
      makeFactCheck('supported', 'auto claim', { targetAnId: 'saf-B-003' }),
    ];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByText('auto')).toBeInTheDocument();
  });

  it('sets isAuto=false when target_an_id is absent', () => {
    const transcript = [makeFactCheck('supported', 'user claim')];
    render(<VerificationSection transcript={transcript} anNodes={NO_AN_NODES} />);
    expect(screen.getByText('user')).toBeInTheDocument();
  });

  it('handles missing web_search_queries gracefully (defaults to empty array)', async () => {
    const entry: TranscriptEntry = {
      type: 'fact-check',
      content: '',
      metadata: { verdict: 'supported', checked_text: 'no queries', explanation: 'ok' },
    };
    render(<VerificationSection transcript={[entry]} anNodes={NO_AN_NODES} />);
    await userEvent.click(screen.getByText('no queries'));
    // No queries section should appear — no crash
    expect(screen.queryByText(/Queries:/)).not.toBeInTheDocument();
  });
});

describe('VerificationSection — automatic check without a web search (t/3413)', () => {
  // The flat shape automatic checks save: no metadata.fact_check.
  const autoEntry = (over: Record<string, unknown> = {}): TranscriptEntry => ({
    type: 'fact-check',
    content: '',
    metadata: {
      source: 'auto', verdict: 'supported', evidence: 'The toll is $9.',
      claim_text: 'toll claim', claim_id: 'AN-7', web_search_used: false, ...over,
    },
  });

  it('labels it auto, marks it, and says the result is the model’s own answer', async () => {
    render(<VerificationSection transcript={[autoEntry()]} anNodes={NO_AN_NODES} />);
    expect(screen.getByText('auto · no web search')).toBeInTheDocument();
    await userEvent.click(screen.getByText('toll claim'));
    expect(screen.getByText(UNSEARCHED_AUTO_TEXT)).toBeInTheDocument();
    expect(screen.getByText('The toll is $9.')).toBeInTheDocument();
    expect(screen.getByText(/AN-7/)).toBeInTheDocument();
    expect(screen.getByText('supported')).toHaveClass('verdict-chip--neutral');
  });

  it.each([{ web_search_used: true }, { verdict: 'pending' }, { source: 'evidence_qbaf' }])(
    'says nothing for %o',
    async (over) => {
      render(<VerificationSection transcript={[autoEntry(over)]} anNodes={NO_AN_NODES} />);
      await userEvent.click(screen.getByText('toll claim'));
      expect(screen.queryByText(UNSEARCHED_AUTO_TEXT)).not.toBeInTheDocument();
      expect(screen.queryByText(/no web search/)).not.toBeInTheDocument();
    },
  );
});

describe('VerificationSection — asked check with no saved web sources (t/3411)', () => {
  const asked = (citations: Array<{ url?: string; title?: string }>) =>
    makeFactCheck('supported', 'asked claim', { webSearchUsed: true, webSearchCitations: citations });

  it('tags it, drops the verdict colour and the web mark, whatever web_search_used says', async () => {
    render(<VerificationSection transcript={[asked([])]} anNodes={NO_AN_NODES} />);
    expect(screen.getByText('user · no web sources')).toBeInTheDocument();
    expect(screen.getByText('supported')).toHaveClass('verdict-chip--neutral');
    await userEvent.click(screen.getByText('asked claim'));
    expect(screen.getByText(NO_RECORDED_SOURCES_TEXT)).toBeInTheDocument();
  });

  it('leaves a check with sources as it was', async () => {
    render(<VerificationSection transcript={[asked([{ title: 'Source A' }])]} anNodes={NO_AN_NODES} />);
    expect(screen.getByText('user · web')).toBeInTheDocument();
    expect(screen.getByText('supported')).toHaveClass('verdict-chip--pass');
    await userEvent.click(screen.getByText('asked claim'));
    expect(screen.queryByText(NO_RECORDED_SOURCES_TEXT)).not.toBeInTheDocument();
  });
});

describe('VerificationSection — check scored from project documents (t/3425)', () => {
  const scored = (computed_strength?: number): TranscriptEntry => ({
    type: 'fact-check',
    content: '',
    metadata: { source: 'evidence_qbaf', claim_text: 'scored claim', computed_strength },
  });

  it.each([
    [0.8, 'supported', 'verdict-chip--pass'],
    [0.2, 'disputed', 'verdict-chip--fail'],
    [0.5, 'unverifiable', 'verdict-chip--flag'],
    [undefined, 'NO VERDICT', 'verdict-chip--neutral'],
  ])('strength %s reads %s', (strength, label, cls) => {
    render(<VerificationSection transcript={[scored(strength)]} anNodes={NO_AN_NODES} />);
    expect(screen.getByText(label)).toHaveClass(cls);
    expect(screen.queryByText(/unknown/)).not.toBeInTheDocument();
    // Scored by the engine, not asked for by a person.
    expect(screen.getByText(/1 auto, 0 user/)).toBeInTheDocument();
  });
});
