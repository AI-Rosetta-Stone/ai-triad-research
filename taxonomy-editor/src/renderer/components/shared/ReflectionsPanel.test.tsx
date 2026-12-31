// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { ReflectionsPanel } from './ReflectionsPanel';

// ── Mocks ────────────────────────────────────────────────────

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

const generatePlainPreview = vi.fn();
vi.mock('../../utils/regeneratePlainDescription', () => ({
  generatePlainPreview: (...args: unknown[]) => generatePlainPreview(...args),
}));

const debateStore: Record<string, any> = {
  reflections: [],
  newItemProposalStatus: {},
  debateGenerating: null,
  activeDebate: null,
  enrichmentStatus: {},
  requestReflections: vi.fn(),
  applyReflectionEdit: vi.fn(),
  retryReflectionEditAfterFix: vi.fn(),
  dismissReflectionEdit: vi.fn(), noteMeaningWarning: vi.fn(),
  applyReflectionProposal: vi.fn(),
  dismissReflectionProposal: vi.fn(),
  retryEnrichment: vi.fn(),
  clearEnrichmentStatus: vi.fn(),
};

vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: (selector: any) => selector(debateStore),
}));

const taxStore: Record<string, any> = { navigateToNode: vi.fn(), campKeys: [] };
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (selector: any) => selector(taxStore),
}));

vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: any) => fn }));

// t/3600: these tests are about other things; the near-copy check is tested with reflectionReview/.
vi.mock('../debate-workspace/reflectionReview/useNearCopies', async original => ({
  ...(await original<Record<string, unknown>>()),
  useNearCopies: (reflections: { pover: string; edits: unknown[]; new_item_proposals?: unknown[] }[]) => ({ failed: false, copies: Object.fromEntries(reflections.flatMap(r => [
    ...r.edits.map((_, i) => [`${r.pover}#edit${i}`, { near: null }]),
    ...(r.new_item_proposals ?? []).map((_, i) => [`${r.pover}#new${i}`, { near: null }]),
  ])) }),
}));
vi.mock('../../types/debate', () => ({
  POVER_INFO: {
    accelerationist: { label: 'Accelerationist', color: 'var(--color-acc)' },
    safetyist: { label: 'Safetyist', color: 'var(--color-saf)' },
    skeptic: { label: 'Skeptic', color: 'var(--color-skp)' },
  },
}));

const LONG_FORMAL = 'A sufficiently long formal DOLCE description that exceeds the minimum length.';

function addReflection() {
  debateStore.reflections = [{
    pover: 'accelerationist',
    label: 'Accelerationist',
    reflection_summary: '',
    edits: [{
      edit_type: 'add',
      status: 'pending',
      category: 'Beliefs',
      node_id: '',
      proposed_label: 'New belief',
      proposed_description: LONG_FORMAL,
      rationale: 'because evidence supports it',
      evidence_entries: [],
    }],
  }];
}

beforeEach(() => {
  localStorage.clear(); // description mode defaults to 'plain'
  addReflection();
});

afterEach(() => { vi.clearAllMocks(); });

describe('ReflectionsPanel — plain description for new (add) proposals', () => {
  it('generates the plain preview on render when default mode is plain (AC1/AC2)', async () => {
    generatePlainPreview.mockResolvedValue('Plain-language version of the belief.');
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);

    await waitFor(() => expect(generatePlainPreview).toHaveBeenCalledWith(LONG_FORMAL));
    expect(await screen.findByText('Plain-language version of the belief.')).toBeInTheDocument();
  });

  it('surfaces a Retry affordance when generation fails instead of silently showing formal (AC3)', async () => {
    generatePlainPreview.mockResolvedValue(null); // AI/vernacular-model failure
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);

    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(retry).toBeInTheDocument();
    expect(screen.getByText(/Couldn't generate a plain description/)).toBeInTheDocument();

    // Retry re-arms generation; a subsequent success replaces the error.
    generatePlainPreview.mockResolvedValue('Recovered plain text.');
    fireEvent.click(retry);
    expect(await screen.findByText('Recovered plain text.')).toBeInTheDocument();
  });
});

// ── Revise cards: current-description box visibility (t/3402) ─
// Regression: EditCardCurrentDesc's visibility guard used to require
// current_description !== proposed_description, hiding the CURRENT box
// entirely on a label-only revise (where the descriptions genuinely match) —
// the user saw the proposed description with zero context on the original.

function addReviseReflection(descriptionChanged: boolean) {
  debateStore.reflections = [{
    pover: 'accelerationist',
    label: 'Accelerationist',
    reflection_summary: '',
    edits: [{
      edit_type: 'revise',
      status: 'pending',
      category: 'Beliefs',
      node_id: 'acc-beliefs-001',
      proposed_label: 'Revised label',
      current_description: 'The original current description.',
      proposed_description: descriptionChanged ? 'A meaningfully different proposed description.' : 'The original current description.',
      rationale: 'because the label was imprecise',
      evidence_entries: [],
    }],
  }];
}

describe('ReflectionsPanel — Revise card current-description visibility (t/3402)', () => {
  it('shows the CURRENT description box on a label-only revise (descriptions match)', () => {
    addReviseReflection(false);
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByText('CURRENT')).toBeInTheDocument();
    // The current description text renders even though it equals the proposed text.
    expect(screen.getAllByText('The original current description.').length).toBeGreaterThan(0);
  });

  it('still shows the CURRENT description box when the description genuinely changed (regression guard)', () => {
    addReviseReflection(true);
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByText('CURRENT')).toBeInTheDocument();
    expect(screen.getByText('The original current description.')).toBeInTheDocument();
  });
});

// ── Plain PROPOSED view for revise/qualify (t/3873) ────────────
// Previously only 'add' proposals generated a plain preview; a revise/qualify
// diff in plain mode just showed the raw formal proposed text.

describe('ReflectionsPanel — plain PROPOSED view for revise/qualify edits (t/3873)', () => {
  const PROPOSED = 'A meaningfully different proposed description.';

  it('generates and shows the plain preview for a revise diff in plain mode, with a toggle beside PROPOSED', async () => {
    generatePlainPreview.mockResolvedValue('Plain version of the revision.');
    addReviseReflection(true);
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);

    await waitFor(() => expect(generatePlainPreview).toHaveBeenCalledWith(PROPOSED));
    expect(await screen.findByText('Plain version of the revision.')).toBeInTheDocument();
    // One toggle on the CURRENT box, one beside PROPOSED.
    expect(screen.getAllByRole('radiogroup', { name: 'Description style' })).toHaveLength(2);
  });

  it('surfaces Retry on generation failure and recovers on retry', async () => {
    generatePlainPreview.mockResolvedValue(null);
    addNoOpGuardReflection({ proposed_description: PROPOSED }); // qualify with a real diff
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);

    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText(/Couldn't generate a plain description/)).toBeInTheDocument();

    generatePlainPreview.mockResolvedValue('Recovered plain qualification.');
    fireEvent.click(retry);
    expect(await screen.findByText('Recovered plain qualification.')).toBeInTheDocument();
  });

  it('does not generate in formal mode — shows the word diff instead', () => {
    localStorage.setItem('taxonomy-editor-description-mode', 'formal');
    addReviseReflection(true);
    const { container } = renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);

    expect(generatePlainPreview).not.toHaveBeenCalled();
    expect(container.querySelector('mark.rp-diff-added')).not.toBeNull();
  });

  it('does not generate for a label-only revise (no description diff to render)', async () => {
    addReviseReflection(false);
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    // Give any (incorrect) effect a tick to fire before asserting it didn't.
    await new Promise(r => setTimeout(r, 0));
    expect(generatePlainPreview).not.toHaveBeenCalled();
  });
});

// ── No-op edit guard (t/3814) ──────────────────────────────────
// Defense-in-depth backstop for t/3813: the generator can propose the current
// description back unchanged (QUALIFY has no way to decline). A true no-op —
// neither label nor description actually changed — must not render as a live,
// approvable proposal. A label-only revise (description unchanged, label
// genuinely different) is a real edit and must stay approvable (t/3402).

function addNoOpGuardReflection(overrides: Partial<{ edit_type: 'revise' | 'qualify'; current_label: string; proposed_label: string; current_description: string; proposed_description: string }>) {
  debateStore.reflections = [{
    pover: 'accelerationist',
    label: 'Accelerationist',
    reflection_summary: '',
    edits: [{
      edit_type: 'qualify',
      status: 'pending',
      category: 'Beliefs',
      node_id: 'acc-beliefs-001',
      current_label: 'Stable label',
      proposed_label: 'Stable label',
      current_description: 'The original current description.',
      proposed_description: 'The original current description.',
      rationale: 'because the evidence qualified this claim',
      evidence_entries: [],
      ...overrides,
    }],
  }];
}

describe('ReflectionsPanel — no-op edit guard (t/3814)', () => {
  it('shows a non-actionable "no change proposed" state when neither label nor description changed', () => {
    addNoOpGuardReflection({});
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByText(/No change proposed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve & Apply' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
  });

  it('tolerates incidental whitespace differences when deciding no-op', () => {
    addNoOpGuardReflection({ proposed_description: '  The original current   description. ' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByText(/No change proposed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve & Apply' })).not.toBeInTheDocument();
  });

  it('stays actionable when the description genuinely changed', () => {
    addNoOpGuardReflection({ proposed_description: 'A meaningfully different proposed description.' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.queryByText(/No change proposed/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve & Apply' })).toBeInTheDocument();
  });

  it('stays actionable on a label-only revise even though the description matches (t/3402 — no regression)', () => {
    addNoOpGuardReflection({ edit_type: 'revise', proposed_label: 'A genuinely different label' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.queryByText(/No change proposed/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve & Apply' })).toBeInTheDocument();
  });
});

// ── propose_new item proposals (t/1773 AC1) ───────────────────

function addProposalReflection() {
  debateStore.reflections = [{
    pover: 'accelerationist',
    label: 'Accelerationist',
    reflection_summary: '',
    edits: [],
    new_item_proposals: [{
      kind: 'propose_new',
      source: 'reflection_new_item',
      node_id: '',
      reason: 'r',
      debate_id: 'd1',
      requires_human_review: true,
      pov: 'accelerationist',
      category: 'Beliefs',
      label: 'Proposed New Belief',
      description: 'A newly proposed belief description.',
      rationale: 'It was surfaced repeatedly in the debate.',
      proposed_edges: [
        { target_node_id: 'acc-B-001', edge_type: 'SUPPORTS', new_node_role: 'source', rationale: 'supports the parent claim', confidence: 0.8 },
      ],
    }],
  }];
}

describe('ReflectionsPanel — propose_new item proposals (t/1773 AC1)', () => {
  beforeEach(() => {
    addProposalReflection();
    debateStore.newItemProposalStatus = {};
  });

  it('renders the new-item option with its label, proposed edges, and Approve/Dismiss actions', () => {
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByText('Proposed New Belief')).toBeInTheDocument();
    expect(screen.getByText('New Item')).toBeInTheDocument();
    expect(screen.getByText(/Proposed edges \(1\)/)).toBeInTheDocument();
    expect(screen.getByText('acc-B-001')).toBeInTheDocument();
    expect(screen.getByText(/SUPPORTS/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve & Apply' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
  });

  it('Approve & Apply calls applyReflectionProposal with the pov + proposal index', async () => {
    debateStore.applyReflectionProposal.mockResolvedValue({ ok: true, createdNodeId: 'acc-B-042' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve & Apply' }));
    await waitFor(() => expect(debateStore.applyReflectionProposal).toHaveBeenCalledWith('accelerationist', 0));
  });

  it('Dismiss calls dismissReflectionProposal', () => {
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(debateStore.dismissReflectionProposal).toHaveBeenCalledWith('accelerationist', 0);
  });
});

describe('ReflectionsPanel — propose_new wing tags (t/4214 R-6b)', () => {
  function addSkepticProposal() {
    addProposalReflection();
    const r = debateStore.reflections[0];
    r.pover = 'skeptic';
    r.label = 'Skeptic';
    r.new_item_proposals[0].pov = 'skeptic';
    debateStore.newItemProposalStatus = {};
  }
  afterEach(() => { debateStore.activeDebate = null; });

  it('a tagged seat starts with its own tag checked, and the choice is passed to apply', async () => {
    addSkepticProposal();
    debateStore.activeDebate = { seat_tags: { skeptic: { pov_tag: 'critical', tag_mode: 'scope' } } };
    debateStore.applyReflectionProposal.mockResolvedValue({ ok: true, createdNodeId: 'skp-beliefs-500' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByRole('group', { name: 'Tags for the new node' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Critical' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Institutional' })).not.toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Institutional' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve & Apply' }));
    await waitFor(() => expect(debateStore.applyReflectionProposal).toHaveBeenCalledWith('skeptic', 0, { povTags: ['critical', 'institutional'] }));
  });

  it('clearing every tag warns that the node leaves every wing\'s Scope, and applies untagged', async () => {
    addSkepticProposal();
    debateStore.activeDebate = { seat_tags: { skeptic: { pov_tag: 'critical', tag_mode: 'scope' } } };
    debateStore.applyReflectionProposal.mockResolvedValue({ ok: true });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Critical' }));
    expect(screen.getByText('No tag: this node will be left out of Critical and Institutional Scope debates. To share it, give it every tag of this perspective.')).toBeInTheDocument();
    expect(screen.queryByText(/common ground/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve & Apply' }));
    await waitFor(() => expect(debateStore.applyReflectionProposal).toHaveBeenCalledWith('skeptic', 0, { povTags: [] }));
  });

  it('an untagged seat starts with no tag checked', () => {
    addSkepticProposal();
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByRole('checkbox', { name: 'Critical' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Institutional' })).not.toBeChecked();
  });

  it('a POV with no tags shows no tag editor', () => {
    addProposalReflection();
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.queryByRole('group', { name: 'Tags for the new node' })).not.toBeInTheDocument();
  });
});

// ── Evidence check (t/3512) ──────────────────────────────────

describe('ReflectionsPanel — unsupported-evidence edits (t/3512)', () => {
  function addFlaggedEdit() {
    debateStore.reflections = [{
      pover: 'accelerationist',
      label: 'Accelerationist',
      reflection_summary: '',
      edits: [{
        edit_type: 'revise',
        status: 'pending',
        category: 'Beliefs',
        node_id: 'acc-beliefs-003',
        current_label: 'Old label',
        proposed_label: 'New label',
        current_description: 'old description',
        proposed_description: LONG_FORMAL,
        rationale: 'because the debate showed it',
        evidence_entries: ['AN-6'],
        evidence_supported: false,
        evidence_note: 'No debate evidence ties this edit to acc-beliefs-003: 1 cited claim(s) do not reference acc-beliefs-003 (AN-6)',
        engagement: { injected: false, citations: 0, claim_count: 0, attacked_count: 0 },
      }],
    }];
  }

  beforeEach(() => { addFlaggedEdit(); });

  it('shows the unsupported badge, the reason, and the never-engaged debate record', () => {
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByText('Unsupported by debate evidence')).toBeInTheDocument();
    expect(screen.getByText(/do not reference acc-beliefs-003/)).toBeInTheDocument();
    expect(screen.getByText('This debate never offered or cited this node.')).toBeInTheDocument();
  });

  it('first Approve click surfaces the refusal and arms an explicit override', async () => {
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: false, error: 'Unsupported by debate evidence — no cited claim references this node.' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Approve & Apply' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply anyway (no evidence)' })).toBeInTheDocument());
    expect(debateStore.applyReflectionEdit).toHaveBeenCalledWith('accelerationist', 0, undefined, { regeneratePhrases: true });
    expect(debateStore.applyReflectionEdit).toHaveBeenCalledTimes(1);
  });

  it('the armed override passes allowUnsupportedEvidence', async () => {
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: false, error: 'Unsupported by debate evidence' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve & Apply' }));
    const overrideBtn = await screen.findByRole('button', { name: 'Apply anyway (no evidence)' });

    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    fireEvent.click(overrideBtn);

    await waitFor(() => expect(debateStore.applyReflectionEdit).toHaveBeenLastCalledWith(
      'accelerationist', 0, undefined, { regeneratePhrases: true, allowUnsupportedEvidence: true },
    ));
  });

  it('bulk adding offers no flagged new item', () => {
    Object.assign(debateStore.reflections[0].edits[0], { edit_type: 'add', node_id: '' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Add new items/ })).toBeNull();
  });
});

const BOUNDARY = 'The speed of capability gains is not the speed of societal impact';

function addTaggedEdit(tagCheck: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  debateStore.reflections = [{
    pover: 'skeptic',
    label: 'Skeptic',
    reflection_summary: '',
    edits: [{
      edit_type: 'revise',
      status: 'pending',
      category: 'Beliefs',
      node_id: 'skp-beliefs-010',
      current_label: 'Old label',
      proposed_label: 'New label',
      current_description: 'old description',
      proposed_description: LONG_FORMAL,
      rationale: 'because the debate showed it',
      evidence_entries: [],
      tag_check: { custodians: [], seat_tag: 'critical', tags_fp: '', text_hash: '', ...tagCheck },
      ...extra,
    }],
  }];
}

describe('Add new items while it runs (t/3022)', () => {
  it('disables both bulk buttons, so a second click applies nothing again', async () => {
    addTaggedEdit({ relation: 'match', target_tags: [] }, { edit_type: 'add', node_id: '' });
    let finish: (v: { ok: boolean }) => void = () => {};
    debateStore.applyReflectionEdit.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    const approve = screen.getByRole('button', { name: /Add new items/ });
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(approve).toBeDisabled();
    expect(approve).toHaveTextContent('Adding…');
    expect(screen.getByRole('button', { name: 'Dismiss All' })).toBeDisabled();
    expect(debateStore.applyReflectionEdit).toHaveBeenCalledTimes(1);
    finish({ ok: true });
    await waitFor(() => expect(approve).not.toBeDisabled());
  });
});

describe('tag check on edit cards (t/4214 R-6)', () => {
  it('shows the target tags, the relation, and each verdict with its cited boundary', () => {
    addTaggedEdit({
      relation: 'shared', target_tags: ['critical', 'institutional'], custodians: ['skeptic.institutional'],
      verdicts: [{ soul: 'skeptic.institutional', verdict: 'conflict', cited: BOUNDARY, reason: 'It asserts the opposite.' }],
    });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    const banner = screen.getByRole('note', { name: 'Tag check' });
    expect(banner).toHaveTextContent('Shared with another tag');
    expect(banner).toHaveTextContent('institutional');
    expect(banner).toHaveTextContent('seat: critical');
    expect(banner).toHaveTextContent('conflict');
    expect(banner).not.toHaveTextContent('Possible'); // the interim rule is lifted (t/4230)
    expect(screen.getByTitle('skeptic.institutional')).toHaveTextContent('Institutional'); // the label, id kept as title
    expect(banner).toHaveTextContent(BOUNDARY);
    expect(banner).toHaveTextContent('It asserts the opposite.');
  });

  it('a verdict whose citation failed verification says so', () => {
    addTaggedEdit({
      relation: 'shared', target_tags: ['critical', 'institutional'],
      verdicts: [{ soul: 'skeptic.institutional', verdict: 'tension', cited: null, reason: 'r', citation_unverified: true }],
    });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    const banner = screen.getByRole('note', { name: 'Tag check' });
    expect(banner).toHaveTextContent('(no verified citation)');
    expect(banner).toHaveTextContent('tension');
    expect(banner).not.toHaveTextContent('Possible');
  });

  it('a POV with no tags shows no tag banner', () => {
    addTaggedEdit({ relation: 'no_tags', target_tags: [], seat_tag: null });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.queryByRole('note', { name: 'Tag check' })).not.toBeInTheDocument();
  });

  it('a cross-tag refusal is shown and arms an explicit cross-wing override, which passes allowCrossTag', async () => {
    addTaggedEdit({ relation: 'foreign', target_tags: ['institutional'] });
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: false, error: 'This node belongs to institutional, not critical. Review it; apply anyway to override.', refusedBy: 'cross_tag' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Approve & Apply' }));
    const overrideBtn = await screen.findByRole('button', { name: 'Apply anyway (different tag)' });
    expect(screen.getByText(/belongs to institutional, not critical/)).toBeInTheDocument();
    expect(debateStore.applyReflectionEdit).toHaveBeenCalledWith('skeptic', 0, undefined, { regeneratePhrases: true });

    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    fireEvent.click(overrideBtn);
    await waitFor(() => expect(debateStore.applyReflectionEdit).toHaveBeenLastCalledWith(
      'skeptic', 0, undefined, { regeneratePhrases: true, allowCrossTag: true },
    ));
  });

  it('an edit flagged by both gates needs both overrides, armed one at a time', async () => {
    addTaggedEdit({ relation: 'foreign', target_tags: ['institutional'] }, { evidence_supported: false, evidence_note: 'no cited claim references it' });
    debateStore.applyReflectionEdit.mockResolvedValueOnce({ ok: false, error: 'Unsupported by debate evidence', refusedBy: 'evidence' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve & Apply' }));
    const evidenceBtn = await screen.findByRole('button', { name: 'Apply anyway (no evidence)' });

    debateStore.applyReflectionEdit.mockResolvedValueOnce({ ok: false, error: 'This node belongs to institutional.', refusedBy: 'cross_tag' });
    fireEvent.click(evidenceBtn);
    const crossBtn = await screen.findByRole('button', { name: 'Apply anyway (different tag)' });

    debateStore.applyReflectionEdit.mockResolvedValueOnce({ ok: true });
    fireEvent.click(crossBtn);
    await waitFor(() => expect(debateStore.applyReflectionEdit).toHaveBeenLastCalledWith(
      'skeptic', 0, undefined, { regeneratePhrases: true, allowUnsupportedEvidence: true, allowCrossTag: true },
    ));
  });

  it('bulk adding takes no tag-flagged item, and the button is gone when nothing is left to take', () => {
    addTaggedEdit({ relation: 'foreign', target_tags: ['institutional'] }, { edit_type: 'add', node_id: '' });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Add new items/ })).toBeNull();
    expect(debateStore.applyReflectionEdit).not.toHaveBeenCalled();
  });

  it('the relation is worded for the reviewer, not the seat', () => {
    addTaggedEdit({ relation: 'foreign', target_tags: ['institutional'] });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByRole('note', { name: 'Tag check' })).toHaveTextContent("Another tag's node (not the seat's)");
  });

  it('bulk adding still takes an own-wing item', async () => {
    addTaggedEdit({ relation: 'own', target_tags: ['critical'] }, { edit_type: 'add', node_id: '' });
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Add new items/ }));
    await waitFor(() => expect(debateStore.applyReflectionEdit).toHaveBeenCalledWith('skeptic', 0, undefined, { regeneratePhrases: false }));
    expect(await screen.findByText('Applied 1.')).toHaveAttribute('role', 'status');
  });
});

describe('tag check wording for untagged targets (CL #3315 review)', () => {
  it('an untagged target is described as out of every wing\'s Scope, not as shared ground', () => {
    debateStore.reflections = [{
      pover: 'skeptic', label: 'Skeptic', reflection_summary: '',
      edits: [{
        edit_type: 'revise', status: 'pending', category: 'Beliefs', node_id: 'skp-beliefs-011',
        current_label: 'Old', proposed_label: 'New', current_description: 'old', proposed_description: LONG_FORMAL,
        rationale: 'r', evidence_entries: [],
        tag_check: { relation: 'untagged_target', custodians: [], seat_tag: 'critical', target_tags: [], tags_fp: '', text_hash: '' },
      }],
    }];
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    const banner = screen.getByRole('note', { name: 'Tag check' });
    expect(banner).toHaveTextContent("Untagged node (in no tag's Scope)");
    expect(banner).not.toHaveTextContent('common ground');
  });
});

describe('ReflectionsPanel — regenerate phrases is on by default (t/3014)', () => {
  const box = () => screen.queryByRole('checkbox', { name: /Regenerate phrases/ });
  const approve = () => fireEvent.click(screen.getByRole('button', { name: 'Approve & Apply' }));
  const applied = () => debateStore.applyReflectionEdit.mock.calls[0][3];

  it.each(['revise', 'qualify'])('%s: checked by default and applied on; unchecking still applies it off', async (type) => {
    addReviseReflection(true);
    debateStore.reflections[0].edits[0].edit_type = type;
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(box()).toBeChecked();
    fireEvent.click(box()!);
    fireEvent.click(box()!);
    approve();
    await waitFor(() => expect(applied()).toMatchObject({ regeneratePhrases: true }));
  });

  it('unchecked applies it off', async () => {
    addReviseReflection(true);
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(box()!);
    approve();
    await waitFor(() => expect(applied()).toMatchObject({ regeneratePhrases: false }));
  });

  it('an edit type with no checkbox applies with it off', async () => {
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />); // the default 'add' edit
    expect(box()).toBeNull();
    approve();
    await waitFor(() => expect(applied()).toMatchObject({ regeneratePhrases: false }));
  });
});

describe('ReflectionsPanel — bulk adding takes new items only (t/3600)', () => {
  it('offers no bulk button for a change to an existing item, and says they are picked on their cards', () => {
    addReviseReflection(true);
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Add new items/ })).toBeNull();
    expect(screen.getByText('Changes to existing ideas are picked one by one on their cards.')).toBeInTheDocument();
  });

  it('a new item never regenerates phrases', async () => {
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />); // the default 'add' edit
    fireEvent.click(screen.getByRole('button', { name: 'Add new items (1)' }));
    await waitFor(() => expect(debateStore.applyReflectionEdit).toHaveBeenCalledWith('accelerationist', 0, undefined, { regeneratePhrases: false }));
  });
});

describe('ReflectionsPanel — a rewrite of an existing item (t/3600)', () => {
  it('says so when a tick no longer applies because the idea changed, until the next tick', () => {
    const now = { id: 'acc-beliefs-010', label: 'Open weights', description: 'Releasing weights widens access.\nEncompasses: audits; local use.' };
    taxStore.accelerationist = { nodes: [now] };
    addReviseReflection(true);
    Object.assign(debateStore.reflections[0].edits[0], {
      node_id: now.id, proposed_label: now.label,
      proposed_description: 'Releasing weights widens access.\nEncompasses: audits; local use; cheaper replication; red-teaming.',
    });
    const view = renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Add “cheaper replication”/ }));
    // Someone else adds that very entry.
    taxStore.accelerationist = { nodes: [{ ...now, description: 'Releasing weights widens access.\nEncompasses: audits; local use; cheaper replication.' }] };
    view.rerender(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByText(/1 of your ticks no longer applies/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Add “red-teaming”/ }));
    expect(screen.queryByText(/no longer applies/)).toBeNull();
    delete taxStore.accelerationist;
  });

  it('does not call its own write a change made elsewhere, even when the save fails', async () => {
    const now = { id: 'acc-beliefs-010', label: 'Open weights', description: 'Releasing weights widens access.\nEncompasses: audits; local use.' };
    taxStore.accelerationist = { nodes: [now] };
    addReviseReflection(true);
    Object.assign(debateStore.reflections[0].edits[0], {
      node_id: now.id, proposed_label: now.label, current_description: now.description,
      proposed_description: 'Releasing weights widens access.\nEncompasses: audits; local use; cheaper replication.',
    });
    // The store writes the idea, then the save fails: the edit stays pending.
    debateStore.applyReflectionEdit.mockImplementation(async (_pov: string, _i: number, text: { description: string }) => {
      taxStore.accelerationist = { nodes: [{ ...now, description: text.description }] };
      return { ok: false, error: 'disk full' };
    });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Add “cheaper replication”/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 1 change' }));
    expect(await screen.findByText('disk full')).toBeInTheDocument();
    expect(screen.queryByText(/changed elsewhere|changed after the debate/)).toBeNull();
    expect(screen.getByRole('checkbox', { name: /Add “cheaper replication”/ })).toBeChecked();
    delete taxStore.accelerationist;
  });

  it('after a failed save, sends the ticks as they now are', async () => {
    const now = { id: 'acc-beliefs-010', label: 'Open weights', description: 'Releasing weights widens access.\nEncompasses: audits; local use.' };
    taxStore.accelerationist = { nodes: [now] };
    addReviseReflection(true);
    Object.assign(debateStore.reflections[0].edits[0], {
      node_id: now.id, proposed_label: now.label, current_description: now.description,
      proposed_description: 'Releasing weights widens access.\nEncompasses: audits; local use; cheaper replication; red-teaming.',
    });
    debateStore.applyReflectionEdit.mockImplementation(async (_pov: string, _i: number, text: { description: string }) => {
      taxStore.accelerationist = { nodes: [{ ...now, description: text.description }] };
      return { ok: false, error: 'disk full' };
    });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Add “cheaper replication”/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Add “red-teaming”/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 2 changes' }));
    await screen.findByText('disk full');

    fireEvent.click(screen.getByRole('checkbox', { name: /Add “red-teaming”/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 1 change' }));

    await waitFor(() => expect(debateStore.applyReflectionEdit).toHaveBeenLastCalledWith('accelerationist', 0,
      { label: now.label, description: 'Releasing weights widens access.\nEncompasses: audits; local use; cheaper replication.' },
      { regeneratePhrases: true, leftOut: ['+ Add “red-teaming”'] }));
    expect(screen.queryByText(/changed elsewhere/)).toBeNull();
    delete taxStore.accelerationist;
  });

  it('offers a mostly-replaced idea as a new item, and leaves the idea alone', async () => {
    const now = { id: 'acc-beliefs-010', label: 'Open weights', description: 'Releasing weights widens access.\nEncompasses: audits; local use.' };
    taxStore.accelerationist = { nodes: [now] };
    addReviseReflection(true);
    Object.assign(debateStore.reflections[0].edits[0], {
      node_id: now.id, proposed_label: now.label, current_description: now.description,
      proposed_description: 'Schools need their own rule.\nEncompasses: classroom limits.',
    });
    debateStore.applyReflectionEditAsNewItem = vi.fn(async () => ({ ok: true, nodeId: 'acc-beliefs-011' }));
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Add as a new item instead' }));
    expect(screen.queryByRole('button', { name: 'Apply changes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to changes' }));
    expect(screen.getByRole('button', { name: 'Add as a new item instead' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Add as a new item instead' }));
    fireEvent.change(screen.getByLabelText('Title for the new item'), { target: { value: 'School rules' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add new item' }));

    expect(await screen.findByText(/Added as a new item:/)).toHaveTextContent('“Open weights” is unchanged.');
    expect(debateStore.applyReflectionEditAsNewItem).toHaveBeenCalledWith('accelerationist', 0,
      { label: 'School rules', description: 'Schools need their own rule.\nEncompasses: classroom limits.' }, {});
    expect(debateStore.applyReflectionEdit).not.toHaveBeenCalled();
    delete taxStore.accelerationist;
  });

  it('applies only the ticked change and passes on what was left out', async () => {
    const now = { id: 'acc-beliefs-010', label: 'Open weights', description: 'Releasing weights widens access.\nEncompasses: audits; local use.' };
    taxStore.accelerationist = { nodes: [now] };
    addReviseReflection(true);
    Object.assign(debateStore.reflections[0].edits[0], {
      node_id: now.id, proposed_label: now.label,
      proposed_description: 'Releasing weights widens access.\nEncompasses: audits; cheaper replication.',
    });
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Add “cheaper replication”/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 1 change' }));
    await waitFor(() => expect(debateStore.applyReflectionEdit).toHaveBeenCalledWith('accelerationist', 0,
      { label: now.label, description: 'Releasing weights widens access.\nEncompasses: audits; local use; cheaper replication.' },
      { regeneratePhrases: true, leftOut: ['− Remove “local use”'] }));
    delete taxStore.accelerationist;
  });
});

// t/3588: nothing starts a `scoped` run now, but a saved debate that ran one still shows it.
describe('ReflectionsPanel — a saved scoped-trial result (t/3588)', () => {
  it('shows the trial note, the change kind and strength, and the scope entries', () => {
    debateStore.reflections = [{
      pover: 'accelerationist',
      label: 'Accelerationist',
      reflection_summary: '',
      instructions: 'scoped',
      edits: [{
        edit_type: 'qualify', status: 'approved', category: 'Beliefs', node_id: 'acc-beliefs-010',
        proposed_label: 'New', proposed_description: LONG_FORMAL, rationale: 'r', evidence_entries: [],
        change_kind: 'add_condition', strength: 'partly_wrong',
        scope_changes: { removed: [{ entry: 'open weights', defeated_by: 'S13' }], added: [] },
      }],
    }];
    renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);
    expect(screen.getByText('New instructions (trial)')).toBeInTheDocument();
    expect(screen.getByText('Add a condition')).toBeInTheDocument();
    expect(screen.getByText('Removes: open weights (defeated by S13)')).toBeInTheDocument();
  });
});
