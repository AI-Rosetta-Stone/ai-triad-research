// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1724 — clicking a POV item (argument-structure taxonomy anchor) in the debate
// PLAN view toggles an inline TaxonomyRefDetail resolved from the client-side
// taxonomy store (no fetch). These tests cover the wiring: click → detail with
// the right node id, click again → toggle off, close button → dismiss.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

// t/4651: TaxNodeDetail (rendered unmocked here) now calls scrollIntoView on open — jsdom
// doesn't implement it.
Element.prototype.scrollIntoView = vi.fn();

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: {} }));

vi.mock('./utils', () => ({
  nodeIdToTab: () => ({ tab: 'acc', colorVar: 'var(--color-acc)' }),
  getNodeLabel: (id: string) => `Label for ${id}`,
  getNodeWeight: () => null,
  focusMainWindowNode: vi.fn(),
  buildExplainPrompt: vi.fn(() => 'prompt'),
  buildSelectionExplainPrompt: vi.fn(() => 'selection prompt'),
  fixMarkdownLinks: (s: string) => s,
  resolvePolRef: () => ({ id: '', relevance: null }),
  getPolicyAction: () => undefined,
}));

vi.mock('../../utils/humanizeSpeakers', () => ({
  humanizeSpeakerIds: (ids: string) => ids,
}));

const lookupPinnedData = vi.fn((id: string) => ({
  type: 'pov' as const,
  pov: 'accelerationist' as const,
  node: { id, label: 'Test Node', category: 'Beliefs', description: 'A description' },
}));

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (selector: (s: Record<string, unknown>) => unknown) => selector({ lookupPinnedData }),
}));

// Stub the reused detail panels so the test targets TaxonomyRefs' wiring, not the panels'
// internals (which pull DescriptionToggle + store hooks of their own). t/4654: a pov fixture
// now renders NodeDetail (via TaxNodeDetail's own wrapper, which supplies the Close button),
// not TaxonomyRefDetail — TaxonomyRefDetail is kept mocked too for the policy/unresolved arm.
vi.mock('../taxonomy/NodeDetail', () => ({
  NodeDetail: ({ node }: { node: { id: string } }) => <div data-testid="ref-detail" data-node={node.id} />,
}));
vi.mock('../taxonomy/TaxonomyRefDetail', () => ({
  TaxonomyRefDetail: ({ nodeId, onClose }: { nodeId: string; onClose: () => void }) => (
    <div data-testid="ref-detail" data-node={nodeId}>
      <button onClick={onClose}>close-detail</button>
    </div>
  ),
}));

import { TaxonomyRefsSection } from './TaxonomyRefs';
import { usePreferencesStore } from '../../store/preferencesStore';

const ANCHOR = 'acc-B-001';

function renderPlan() {
  const stageDiagnostics = [
    {
      stage: 'plan',
      raw_response: '',
      work_product: {
        strategic_goal: 'Win the point',
        argument_structure: [
          { point: 'P1', evidence: 'E1', taxonomy_anchor: ANCHOR },
        ],
      },
    },
  ];
  return renderWithTopic(<TaxonomyRefsSection refs={[]} stageDiagnostics={stageDiagnostics} forceExpanded />);
}

describe('TaxonomyRefsSection — PLAN anchor → node popup (t/1724, t/1327)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  // t/2474: the chip reads the node's label, is named "Open node: <label> (<id>)", carries the id as its tooltip, and opens the shared popup card.
  const chip = () => screen.getByRole('button', { name: `Open node: Test Node (${ANCHOR})` });

  it('renders the anchor as a keyboard-accessible button with a popup, no popup until clicked', () => {
    renderPlan();
    expect(chip().getAttribute('aria-haspopup')).toBe('dialog');
    expect(chip().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('t/2474: the chip text is the node label, not the id; the id is the tooltip', () => {
    renderPlan();
    expect(chip().textContent).toBe('Test Node');
    expect(chip().getAttribute('title')).toBe(ANCHOR);
  });

  it('clicking the anchor opens the popup card for that node id; nothing renders inline', () => {
    const { container } = renderPlan();
    fireEvent.click(chip());
    const dlg = screen.getByRole('dialog', { name: 'Test Node' });
    expect(dlg.textContent).toContain(ANCHOR);
    expect(dlg.textContent).toContain('A description');
    expect(lookupPinnedData).toHaveBeenCalledWith(ANCHOR);
    expect(chip().getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.tax-node-detail-wrapper')).toBeNull();
    expect(screen.queryByTestId('ref-detail')).toBeNull();
  });

  it('clicking the same anchor again closes the popup', () => {
    renderPlan();
    fireEvent.click(chip());
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(chip());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the popup Close control dismisses it and focus returns to the chip', () => {
    renderPlan();
    chip().focus();
    fireEvent.click(chip());
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(chip()).toHaveFocus();
  });
});

describe('AnticipatedBox — legacy object-shape items (t/3418, React #31 regression)', () => {
  beforeEach(() => { vi.clearAllMocks(); usePreferencesStore.setState({ viewMode: 'advanced' }); });

  it('renders without throwing when anticipated_challenges/responses are legacy {challenge, type} objects', () => {
    const stageDiagnostics = [
      {
        stage: 'plan',
        raw_response: '',
        work_product: {
          strategic_goal: 'Win the point',
          anticipated_challenges: [{ challenge: 'They will cite cost.', type: 'economic' }],
          anticipated_responses: [{ challenge: 'Point to long-run savings.' }],
        },
      },
    ];
    expect(() =>
      renderWithTopic(<TaxonomyRefsSection refs={[]} stageDiagnostics={stageDiagnostics} forceExpanded />)
    ).not.toThrow();
    expect(screen.getByText('economic: They will cite cost.')).toBeInTheDocument();
    expect(screen.getByText('Point to long-run savings.')).toBeInTheDocument();
  });

  it('still renders plain tagged-string items (new schema) unchanged', () => {
    const stageDiagnostics = [
      {
        stage: 'plan',
        raw_response: '',
        work_product: {
          strategic_goal: 'Win the point',
          anticipated_challenges: ['economic: They will cite cost.'],
        },
      },
    ];
    renderWithTopic(<TaxonomyRefsSection refs={[]} stageDiagnostics={stageDiagnostics} forceExpanded />);
    expect(screen.getByText('economic: They will cite cost.')).toBeInTheDocument();
  });
});

describe('TheoryLink doc links — mounts f + g (t/2347, text form t/2153)', () => {
  it('puts the artifact-guide link in the BODY of BRIEF and PLAN (never in the summary) and the citation-diagnostics link in the statement footer, in Simple view', () => {
    usePreferencesStore.setState({ viewMode: 'simple' });
    const stageDiagnostics = [
      { stage: 'brief', raw_response: '', work_product: { situation_assessment: 'sa' } },
      { stage: 'plan', raw_response: '', work_product: { strategic_goal: 'g', argument_structure: [] } },
    ];
    const entry = { id: 'e1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'x', taxonomy_refs: [], caveats: ['c1'] } as unknown as Parameters<typeof TaxonomyRefsSection>[0]['entry'];

    renderWithTopic(<TaxonomyRefsSection refs={[]} entry={entry} stageDiagnostics={stageDiagnostics} forceExpanded />);

    // (f) the artifact-guide link is the first line of the body of both the BRIEF and PLAN sections, not inside the <summary> that toggles them
    const guides = screen.getAllByRole('link', { name: /^Artifact guide, opens on GitHub in your browser/ });
    expect(guides).toHaveLength(2);
    for (const g of guides) {
      expect(g.closest('summary')).toBeNull();
      expect(g.closest('.debate-reasoning-section-body')).not.toBeNull();
    }
    // (g) the citation-diagnostics link sits in the statement footer; the label says it is technical (TL ruling, t/2153)
    expect(screen.getByRole('link', { name: /^Citation diagnostics design \(technical\), opens on GitHub/ })).toBeInTheDocument();
  });
});
