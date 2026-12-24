// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1587 characterization of HarvestDialog, written against the ORIGINAL (CC 39) code and kept
// green through the extraction. The debate extractors (harvestUtils.extract*) are stubbed so the
// tests pin the dialog's own wiring: loading, concessions, synthesis metadata, QBAF pre-uncheck,
// the three AI generators (prompts, parsing, fallbacks) and the apply sequence.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

const h = vi.hoisted(() => ({
  api: {
    harvestCreateConflict: vi.fn(), harvestUpdateSteelman: vi.fn(), harvestAddDebateRef: vi.fn(),
    harvestAddVerdict: vi.fn(), harvestQueueConcept: vi.fn(), harvestSaveManifest: vi.fn(), generateText: vi.fn(),
  },
  record: vi.fn(),
  debateState: { activeDebate: null as unknown, debateModel: '' },
  tax: {} as Record<string, unknown>,
  flags: {} as Record<string, boolean>,
  regen: vi.fn(),
  ext: {
    conflicts: vi.fn(), steelmans: vi.fn(), refs: vi.fn(), verdicts: vi.fn(), concepts: vi.fn(),
  },
}));
vi.mock('@bridge', () => ({ api: h.api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('../../hooks/useDebateStore', () => {
  const useDebateStore = Object.assign(
    (sel: (s: unknown) => unknown) => sel(h.debateState),
    { getState: () => h.debateState },
  );
  return { useDebateStore };
});
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(() => h.tax, { getState: () => h.tax }),
  getStoredModel: () => 'stored-model',
}));
vi.mock('../../hooks/useFeatureFlags', () => ({
  useFeatureFlagStore: { getState: () => ({ flags: h.flags }) },
}));
vi.mock('../taxonomy/QbafOverlay', () => ({ QbafClaimBadge: () => null }));
vi.mock('../../utils/regeneratePlainDescription', () => ({ triggerPovNodeRegeneration: h.regen }));
vi.mock('../../utils/harvestUtils', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  extractConflictCandidates: h.ext.conflicts,
  extractSteelmanCandidates: h.ext.steelmans,
  extractDebateRefCandidates: h.ext.refs,
  extractVerdictCandidates: h.ext.verdicts,
  extractConceptCandidates: h.ext.concepts,
}));

import { HarvestDialog } from './HarvestDialog';

const api = h.api;
const onClose = vi.fn();

const node = (id: string, label = `L-${id}`, over: Record<string, unknown> = {}) => ({ id, label, description: `D-${id}`, ...over });
const conflict = (id: string, over: Record<string, unknown> = {}) => ({
  id, point: `Point ${id}`, positions: [{ pover: 'accelerationist', stance: 'for' }, { pover: 'safetyist', stance: 'against' }],
  linkedNodes: ['acc-b-1', 'saf-b-1'], checked: true, warnings: [] as string[], ...over,
});
const steelman = (id: string, over: Record<string, unknown> = {}) => ({
  id, targetNodeId: 'saf-b-1', targetNodeLabel: 'Target', attackerPov: 'accelerationist', currentSteelman: '', proposedSteelman: '',
  sourceEntryId: 'e1', sourceExcerpt: `Excerpt ${id} about progress and innovation speed`, checked: true, warnings: [] as string[], ...over,
});
const verdict = (id: string, over: Record<string, unknown> = {}) => ({
  id, conflict: `Conflict ${id}`, prevails: 'C1', criterion: 'evidence_weight', rationale: 'Because', whatWouldChange: 'New data',
  targetConflictId: null, checked: true, warnings: [] as string[], ...over,
});
const concept = (id: string, over: Record<string, unknown> = {}) => ({
  id, text: `Concept text ${id}`, speaker: 'safetyist', sourceEntryId: 'e', suggestedLabel: '', suggestedDescription: '',
  suggestedPov: 'safetyist', suggestedCategory: 'Beliefs', checked: true, warnings: [] as string[], ...over,
});

function resetTax() {
  h.tax = {
    accelerationist: { nodes: [node('acc-b-1', 'Acc belief')] },
    safetyist: { nodes: [node('saf-b-1', 'Saf belief', { graph_attributes: { steelman_vulnerability: { from_accelerationist: 'Existing steelman' } } }), node('saf-d-1', 'Old node', { superseded_by: 'saf-b-1' })] },
    skeptic: { nodes: [node('skp-b-1', 'Skp belief')] },
    situations: { nodes: [node('sit-1', 'Situation one')] },
    supersededNodes: { accelerationist: [], safetyist: [], skeptic: [] },
    updatePovNode: vi.fn(),
  };
}
const DEBATE = { id: 'debate-12345678-xyz', title: 'Pause debate', transcript: [] as unknown[], argument_network: undefined as unknown };
function setDebate(over: Record<string, unknown> = {}) { h.debateState.activeDebate = { ...DEBATE, ...over }; }
function extract(o: { conflicts?: unknown[]; steelmans?: unknown[]; verdicts?: unknown[]; concepts?: unknown[] }) {
  h.ext.conflicts.mockReturnValue(o.conflicts ?? []);
  h.ext.steelmans.mockReturnValue(o.steelmans ?? []);
  h.ext.verdicts.mockReturnValue(o.verdicts ?? []);
  h.ext.concepts.mockReturnValue(o.concepts ?? []);
}
const mount = (props: Record<string, unknown> = {}) => renderWithTopic(<HarvestDialog onClose={onClose} {...props} />);
const selectAll = () => screen.queryAllByRole('button', { name: /^Select all in this group/ }).forEach(b => fireEvent.click(b));
/** Ticks every row: the two groups Apply never saves have no Select all. */
const tickRows = () => (screen.queryAllByRole('checkbox') as HTMLInputElement[]).forEach(b => { if (!b.checked) fireEvent.click(b); });
/** Everything opens unticked (t/3152). This chooses it all, except the items a test marks `checked: false`. */
const mountDebate = (o: Parameters<typeof extract>[0] = {}, debate: Record<string, unknown> = {}) => {
  setDebate(debate); extract(o);
  const view = mount();
  selectAll();
  const items = [o.conflicts, o.steelmans, o.verdicts, o.concepts].flatMap(list => (list ?? []) as { checked?: boolean }[]);
  const boxes = screen.queryAllByRole('checkbox');
  items.forEach((item, i) => { if (item.checked === false) fireEvent.click(boxes[i]); });
  return view;
};
const headings = () => screen.getAllByRole('heading', { level: 3 }).map(e => e.textContent);
const applyBtn = () => screen.getByRole('button', { name: /^(Apply \d+ items?|Applying\.\.\.)$/ });

describe('HarvestDialog characterization (t/1587)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    resetTax();
    h.debateState.activeDebate = null; h.debateState.debateModel = '';
    h.flags = {};
    h.record.mockReset(); h.regen.mockReset(); onClose.mockReset();
    for (const f of Object.values(h.ext)) f.mockReset().mockReturnValue([]);
    for (const f of Object.values(api)) f.mockReset();
    api.generateText.mockResolvedValue({ text: '' });
    api.harvestSaveManifest.mockResolvedValue(undefined);
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  describe('frame', () => {
    it('renders nothing with neither a debate nor file data', () => {
      const { container } = mount();
      expect(container.firstChild).toBeNull();
    });

    it('debate mode is a modal: overlay, role, aria; overlay click closes, dialog click does not', () => {
      mountDebate();
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(dialog).toHaveClass('dialog', 'harvest-dialog');
      const title = screen.getByRole('heading', { level: 2, name: 'Harvest Debate Findings' });
      expect(dialog).toHaveAttribute('aria-labelledby', title.id);
      expect(title.id).not.toBe('');
      expect(document.querySelector('.dialog-overlay')).not.toBeNull();
      fireEvent.click(dialog);
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(document.querySelector('.dialog-overlay')!);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Select findings to promote into the taxonomy. Review and edit before applying.')).toBeInTheDocument();
    });

    it('Escape closes the modal in debate mode', () => {
      mountDebate();
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
    });

    it('file mode is inline: no overlay, role, aria or title id; Escape does nothing', () => {
      mount({ fileData: { conflicts: [conflict('c1')] } });
      const dlg = document.querySelector('.harvest-dialog') as HTMLElement;
      expect(dlg.className).toBe('harvest-dialog');
      expect(dlg).not.toHaveAttribute('role');
      expect(dlg).not.toHaveAttribute('aria-modal');
      expect(dlg).not.toHaveAttribute('aria-labelledby');
      expect(screen.getByRole('heading', { level: 2 })).not.toHaveAttribute('id');
      expect((dlg.parentElement as HTMLElement).className).toBe('');
      fireEvent.click(dlg.parentElement!);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
    });

    it('empty debate shows the empty notice and a disabled Apply 0 items; no Generate button', () => {
      mountDebate();
      expect(screen.getByText('No harvestable findings in this debate. Run a synthesis first.')).toBeInTheDocument();
      expect(applyBtn()).toBeDisabled();
      expect(applyBtn()).toHaveTextContent('Apply 0 items');
      expect(screen.queryByRole('button', { name: /Generate/ })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('loading', () => {
    it('file mode shows only conflicts, steelmans, verdicts and concepts from the file and never calls the extractors', () => {
      mount({ fileData: { conflicts: [conflict('c1')], steelmans: [steelman('s1')], verdicts: [verdict('v1')], concepts: [concept('k1')], proposals: [{ x: 1 }] } });
      expect(headings()).toEqual(['Conflicts (0/1)', 'Steelman Refinements (0/1)', 'Preference Verdicts (0/1)', 'New Concepts (0/1)']);
      expect(h.ext.conflicts).not.toHaveBeenCalled();
      expect(h.ext.steelmans).not.toHaveBeenCalled();
      expect(screen.queryByText(/No harvestable/)).not.toBeInTheDocument();
    });

    it('file mode with missing arrays shows the empty notice', () => {
      mount({ fileData: {} });
      expect(screen.getByText(/No harvestable findings/)).toBeInTheDocument();
    });

    it('debate mode passes the debate, a label lookup and the full node-id set (POV + superseded + situations) to the extractors', () => {
      mountDebate({ conflicts: [conflict('c1')] });
      expect(h.ext.conflicts).toHaveBeenCalledWith(h.debateState.activeDebate);
      const [debate, getLabel] = h.ext.steelmans.mock.calls[0];
      expect(debate).toBe(h.debateState.activeDebate);
      expect(getLabel('acc-b-1')).toBe('Acc belief');
      expect(getLabel('saf-d-1')).toBe('Old node'); // superseded still labelled (t/4355)
      expect(getLabel('sit-1')).toBe('Situation one');
      expect(getLabel('nope')).toBeNull();
      const [d2, ids] = h.ext.concepts.mock.calls[0];
      expect(d2).toBe(h.debateState.activeDebate);
      expect([...ids].sort()).toEqual(['acc-b-1', 'saf-b-1', 'saf-d-1', 'sit-1', 'skp-b-1']);
      expect(h.ext.verdicts).toHaveBeenCalledWith(h.debateState.activeDebate);
    });

    it('shows all extracted sections with their counts', () => {
      mountDebate({ conflicts: [conflict('c1'), conflict('c2', { checked: false })], steelmans: [steelman('s1')], verdicts: [verdict('v1')], concepts: [concept('k1')] });
      expect(headings()).toEqual(['Conflicts (1/2)', 'Steelman Refinements (1/1)', 'Preference Verdicts (1/1)', 'New Concepts (1/1)']);
      expect(applyBtn()).toHaveTextContent('Apply 4 items');
    });

    it('a superseded steelman target is rewritten to the survivor with its label; live targets are untouched', () => {
      (h.tax.safetyist as { nodes: unknown[] }).nodes.push(node('saf-b-2', 'Survivor'));
      (h.tax.safetyist as { nodes: Record<string, unknown>[] }).nodes[1].superseded_by = 'saf-b-2';
      mountDebate({ steelmans: [steelman('s1', { targetNodeId: 'saf-d-1', targetNodeLabel: 'Old' }), steelman('s2', { targetNodeId: 'acc-b-1', targetNodeLabel: 'Live' })] });
      expect(screen.getByText('Survivor')).toBeInTheDocument();
      expect(screen.queryByText('Old')).not.toBeInTheDocument();
      expect(screen.getByText('Live')).toBeInTheDocument();
    });

    it('fills the current steelman from the taxonomy node: object form by attacker POV, string form, or leaves it', () => {
      const gp = (h.tax.safetyist as { nodes: Record<string, unknown>[] }).nodes;
      gp.push(node('saf-b-9', 'String sv', { graph_attributes: { steelman_vulnerability: 'Plain string steelman' } }));
      gp.push(node('saf-b-8', 'No sv'));
      mountDebate({ steelmans: [
        steelman('s1', { targetNodeId: 'saf-b-1' }),
        steelman('s2', { targetNodeId: 'saf-b-9', targetNodeLabel: 'T9' }),
        steelman('s3', { targetNodeId: 'saf-b-1', attackerPov: 'skeptic', targetNodeLabel: 'T3' }),
        steelman('s4', { targetNodeId: 'saf-b-8', targetNodeLabel: 'T8' }),
        steelman('s5', { targetNodeId: 'unknown-node', targetNodeLabel: 'T5', currentSteelman: 'kept' }),
      ] });
      expect(screen.getByText('Existing steelman')).toBeInTheDocument();
      expect(screen.getByText('Plain string steelman')).toBeInTheDocument();
      expect(screen.getAllByText('Current:')).toHaveLength(3);
      // s5 had a currentSteelman but no node: the effect leaves it alone
      expect(screen.getByText('kept')).toBeInTheDocument();
    });

    describe('nothing starts chosen (t/3152)', () => {
      const boxes = () => (screen.getAllByRole('checkbox') as HTMLInputElement[]);
      const open = (o: Parameters<typeof extract>[0]) => { setDebate(); extract(o); return mount(); };

      it('opening the dialog and pressing nothing accepts nothing', () => {
        open({ conflicts: [conflict('c1')], steelmans: [steelman('s1')], verdicts: [verdict('v1')], concepts: [concept('k1')] });
        expect(boxes().map(b => b.checked)).toEqual([false, false, false, false]);
        expect(screen.getByRole('status')).toHaveTextContent('0 of 4 chosen');
        expect(applyBtn()).toHaveTextContent('Apply 0 items');
        expect(applyBtn()).toBeDisabled();
        // the details show before an item is chosen
        expect(document.querySelectorAll('.harvest-item-body')).toHaveLength(4);
      });

      it('file mode starts unticked even when the file says ticked', () => {
        mount({ fileData: { conflicts: [conflict('c1'), conflict('c2')] } });
        expect(boxes().map(b => b.checked)).toEqual([false, false]);
      });

      it('Select all chooses one group only, and the count follows', () => {
        open({ conflicts: [conflict('c1'), conflict('c2')], verdicts: [verdict('v1')] });
        fireEvent.click(screen.getByRole('button', { name: 'Select all in this group: Conflicts' }));
        expect(boxes().map(b => b.checked)).toEqual([true, true, false]);
        expect(screen.getByRole('status')).toHaveTextContent('2 of 3 chosen');
        expect(screen.getByRole('button', { name: 'Select all in this group: Conflicts' })).toBeDisabled();
      });

      it('offers no Select all on the two groups Apply never saves, and says "1 item"', () => {
        setDebate({ transcript: [{ type: 'concluding', metadata: { synthesis: { taxonomy_proposals: [{ label: 'P' }] } } }] });
        extract({ verdicts: [verdict('v1')] });
        mount();
        expect(screen.queryByRole('button', { name: 'Select all in this group: New Node Proposals' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Select all in this group: Preference Verdicts' }));
        expect(applyBtn()).toHaveTextContent(/^Apply 1 item$/);
      });

      it('shift-click gives the rows back to the last one clicked the same state', () => {
        open({ conflicts: [conflict('c1'), conflict('c2'), conflict('c3'), conflict('c4')] });
        fireEvent.click(boxes()[0]);
        fireEvent.click(boxes()[2], { shiftKey: true });
        expect(boxes().map(b => b.checked)).toEqual([true, true, true, false]);
        fireEvent.click(boxes()[1], { shiftKey: true });
        expect(boxes().map(b => b.checked)).toEqual([true, false, false, false]);
      });
    });

    describe('concession candidates', () => {
      const hist = (type: string, debate: string, bdi = 'belief', extra: Record<string, unknown> = {}) =>
        ({ concession_type: type, debate_id: debate, bdi_impact: bdi, text: `t-${type}`, speaker: 'sp', conceded_to: 'ct', ...extra });
      const withHistory = (id: string, history: unknown, pov = 'skeptic') => {
        (h.tax[pov] as { nodes: unknown[] }).nodes.push(node(id, `Label ${id}`, { concession_history: history }));
      };
      it('needs weighted score >= 3 over >= 2 debates; maps the type, top BDI layer and evidence', () => {
        withHistory('skp-q', [hist('full', 'd1'), hist('full', 'd2'), hist('full', 'd2', 'desire'), hist('tactical', 'd3')]);          // 3.0 → qualify
        withHistory('skp-w', [1, 2, 3, 4, 5].map((i) => hist('full', `d${i}`, 'intention')).concat([hist('conditional', 'd9', 'intention')]).slice(0, 4).concat([hist('conditional', 'd6', 'intention'), hist('conditional', 'd7', 'intention')])); // 4*1+0.5*2=5.0 → weaken
        withHistory('skp-r', [1, 2, 3, 4, 5, 6].map((i) => hist('full', `d${i}`)));                                                  // 6.0 → retire
        withHistory('skp-low', [hist('full', 'd1'), hist('full', 'd2'), hist('conditional', 'd3')]);                                  // 2.5 → no
        withHistory('skp-onedeb', [hist('full', 'd1'), hist('full', 'd1'), hist('full', 'd1')]);                                      // 1 debate → no
        withHistory('skp-empty', []);
        withHistory('skp-nonarray', 'oops');
        mountDebate();
        tickRows();
        expect(headings()).toEqual(['Concession-Driven Updates (3/3)']);
        const html = document.body.textContent!;
        expect(html).toContain('Label skp-q');
        expect(html).toContain('Label skp-w');
        expect(html).toContain('Label skp-r');
        expect(html).not.toContain('Label skp-low');
        expect(html).not.toContain('Label skp-onedeb');
        const badges = [...document.querySelectorAll('.harvest-item-header')].map(e => e.textContent);
        expect(badges[0]).toContain('qualify');
        expect(badges[1]).toContain('weaken');
        expect(badges[2]).toContain('retire');
        expect(badges[0]).toMatch(/belief$/);   // 3 belief vs 1 desire vs ... top is belief
        expect(badges[1]).toMatch(/intention$/);
        expect(screen.getByText(/Weighted score: 3\.0 \/ 3 across 3 debates/)).toBeInTheDocument();
        expect(screen.getByText(/Weighted score: 6\.0 \/ 3 across 6 debates/)).toBeInTheDocument();
        expect(screen.getByText(/Retiring this node will archive it/)).toBeInTheDocument();
        expect(screen.getAllByText(/Concession evidence:/)).toHaveLength(3);
        expect(screen.getAllByText('sp → ct').length).toBeGreaterThan(0);
      });
      it('singular "debate" wording, 150/120 truncation, unchecking keeps the body, and the id order is hc-0.. across POVs', () => {
        const long = 'x'.repeat(200);
        (h.tax.accelerationist as { nodes: unknown[] }).nodes.push(node('acc-c', 'Acc concession', { description: long, concession_history: [hist('full', 'd1', 'belief', { text: long }), hist('full', 'd2'), hist('full', 'd2')] }));
        mountDebate();
        tickRows();
        expect(screen.getByText(/across 2 debates/)).toBeInTheDocument();
        const nodeDesc = document.querySelector('.harvest-concession-node')!.textContent!;
        expect(nodeDesc).toContain('x'.repeat(150) + '...');
        expect(nodeDesc).not.toContain('x'.repeat(151));
        const text = document.querySelector('.harvest-concession-text')!.textContent!;
        expect(text).toBe(`"${'x'.repeat(120)}..."`);
        fireEvent.click(screen.getAllByRole('checkbox')[0]);
        expect(document.querySelector('.harvest-item-body')).not.toBeNull();
        expect(headings()).toEqual(['Concession-Driven Updates (0/1)']);
      });
      it('a pov file without nodes is skipped; unknown concession types weigh 0 and default BDI is belief', () => {
        h.tax.skeptic = null;
        withHistory('acc-z', [hist('mystery', 'd1', 'x'), hist('full', 'd2', 'x'), hist('full', 'd3', 'x'), hist('full', 'd4', 'x')], 'accelerationist');
        mountDebate();
        expect(document.querySelector('.harvest-item-header')!.textContent).toMatch(/qualify.*x$/);
        expect(screen.getByText(/Weighted score: 3\.0/)).toBeInTheDocument();
      });
    });

    describe('synthesis metadata', () => {
      const concluding = (synthesis: unknown) => ({ type: 'concluding', metadata: { synthesis } });
      it('parses proposals and modifications with defaults and node labels (POV, situation, unknown)', () => {
        mountDebate({}, { transcript: [{ type: 'opening' }, concluding({
          taxonomy_proposals: [{ label: 'Prop A', description: 'desc', pov: 'skeptic', category: 'Desires', rationale: 'why', source_claims: ['C1', 'C2'] }, {}],
          taxonomy_modifications: [
            { node_id: 'acc-b-1', modification_type: 'refine_description', suggested_change: 'New text', rationale: 'r', source_claims: ['C9'] },
            { node_id: 'sit-1' }, { node_id: 'ghost-node' },
          ],
        })] });
        tickRows();
        expect(headings()).toEqual(['New Node Proposals (2/2)', 'Node Modifications (3/3)']);
        expect(screen.getByText('Prop A')).toBeInTheDocument();
        expect(screen.getByText('(untitled)')).toBeInTheDocument();
        expect(screen.getByText('Acc belief')).toBeInTheDocument();
        expect(screen.getByText('Situation one')).toBeInTheDocument();
        expect(screen.getAllByText('ghost-node')).toHaveLength(2); // label falls back to the id, plus the node code
        expect(screen.getByText('Source claims: C1, C2')).toBeInTheDocument();
        expect(screen.getByText('Source claims: C9')).toBeInTheDocument();
        const items = [...document.querySelectorAll('.harvest-item-header')].map(e => e.textContent);
        expect(items.some(t => /\(untitled\).*situations.*Intentions/.test(t!))).toBe(true);
        expect(items.some(t => /Situation one.*refine description/.test(t!))).toBe(true);
      });
      it('no concluding entry, or no synthesis in it, adds nothing; non-array lists are ignored', () => {
        mountDebate({}, { transcript: [{ type: 'concluding', metadata: {} }] });
        expect(screen.getByText(/No harvestable/)).toBeInTheDocument();
        cleanup();
        mountDebate({}, { transcript: [concluding({ taxonomy_proposals: 'x', taxonomy_modifications: {} })] });
        expect(screen.getByText(/No harvestable/)).toBeInTheDocument();
      });
      it('proposals and modifications are not part of the checked-item count except modifications', () => {
        mountDebate({ conflicts: [conflict('c1')] }, { transcript: [concluding({ taxonomy_proposals: [{ label: 'P' }], taxonomy_modifications: [{ node_id: 'acc-b-1', modification_type: 'refine_description', suggested_change: 'x' }] })] });
        expect(applyBtn()).toHaveTextContent('Apply 2 items');
      });
    });

    it('the load effect reruns when the debate id changes but not on an unrelated re-render', () => {
      setDebate({ id: 'd-1' }); extract({ conflicts: [conflict('c1')] });
      const { rerender } = mount();
      expect(h.ext.conflicts).toHaveBeenCalledTimes(1);
      rerender(<HarvestDialog onClose={onClose} />);
      expect(h.ext.conflicts).toHaveBeenCalledTimes(1);
      setDebate({ id: 'd-2' });
      rerender(<HarvestDialog onClose={onClose} />);
      expect(h.ext.conflicts).toHaveBeenCalledTimes(2);
    });
  });

  describe('sections', () => {
    it('conflict section: toggle, badges, positions, label/description edits, warnings', () => {
      mountDebate({ conflicts: [conflict('c1', { bdiLayer: 'belief', resolvability: 'needs_data', generatedLabel: 'Gen label', generatedDescription: 'Gen desc', warnings: ['W1'] })] });
      expect(screen.getByText('Point c1')).toBeInTheDocument();
      expect(screen.getByText('belief')).toBeInTheDocument();
      expect(screen.getByText('needs data')).toBeInTheDocument();
      expect(screen.getByText('accelerationist:')).toBeInTheDocument();
      expect(screen.getByText('W1')).toBeInTheDocument();
      fireEvent.change(screen.getByDisplayValue('Gen label'), { target: { value: 'Edited' } });
      fireEvent.change(screen.getByDisplayValue('Gen desc'), { target: { value: 'Edited desc' } });
      expect(screen.getByDisplayValue('Edited')).toBeInTheDocument();
      expect(screen.getByDisplayValue('Edited desc')).toBeInTheDocument();
      fireEvent.click(screen.getAllByRole('checkbox')[0]);
      expect(screen.getByText('W1')).toBeInTheDocument(); // details stay on an unticked item
      expect(headings()).toEqual(['Conflicts (0/1)']);
      fireEvent.click(screen.getAllByRole('checkbox')[0]);
      expect(screen.getByText('W1')).toBeInTheDocument();
    });

    it('conflict without generated label shows no editor and no optional badges', () => {
      mountDebate({ conflicts: [conflict('c1')] });
      expect(screen.queryByText(/^Label:/)).not.toBeInTheDocument();
      expect(document.querySelectorAll('.harvest-badge')).toHaveLength(0);
    });

    it('steelman section: source vs proposed textarea, edit, toggle', () => {
      mountDebate({ steelmans: [steelman('s1'), steelman('s2', { proposedSteelman: 'Proposed text', warnings: ['Short'] })] });
      expect(screen.getAllByText('from accelerationist')).toHaveLength(2);
      expect(screen.getByText(/Excerpt s1/)).toBeInTheDocument();
      fireEvent.change(screen.getByDisplayValue('Proposed text'), { target: { value: 'Edited steelman' } });
      expect(screen.getByDisplayValue('Edited steelman')).toBeInTheDocument();
      expect(screen.getByText('Short')).toBeInTheDocument();
      fireEvent.click(screen.getAllByRole('checkbox')[1]);
      expect(headings()).toEqual(['Steelman Refinements (1/2)']);
    });

    it('verdict section: criterion, prevails (claim id resolved through the synthesis argument map), rationale, toggle', () => {
      const synth = { type: 'concluding', metadata: { synthesis: { argument_map: [{ claim_id: 'C1', claim: 'AI is safe', claimant: 'skeptic' }] } } };
      mountDebate({ verdicts: [verdict('v1'), verdict('v2', { prevails: 'C7', whatWouldChange: undefined, warnings: ['VW'] }), verdict('v3', { prevails: 'free text' })] }, { transcript: [synth] });
      expect(screen.getAllByText('evidence weight')).toHaveLength(3);
      expect(screen.getByText(/skeptic: "AI is safe"/)).toBeInTheDocument();
      expect(screen.getByText('C7')).toBeInTheDocument();
      expect(screen.getByText('free text')).toBeInTheDocument();
      expect(screen.getAllByText('Would change if:')).toHaveLength(2);
      expect(screen.getByText('VW')).toBeInTheDocument();
      fireEvent.click(screen.getAllByRole('checkbox')[0]);
      expect(headings()).toEqual(['Preference Verdicts (2/3)']);
    });

    it('verdict prevails without a concluding entry or argument map stays as written', () => {
      mountDebate({ verdicts: [verdict('v1', { prevails: 'C1' })] });
      expect(screen.getByText('C1')).toBeInTheDocument();
    });

    it('concept section: truncated title, source vs editor, edits for label / perspective / category / description', () => {
      mountDebate({ concepts: [concept('k1', { text: 'y'.repeat(120) }), concept('k2', { suggestedLabel: 'Sug', suggestedDescription: 'Sug desc', warnings: ['CW'] })] });
      expect(screen.getByText('y'.repeat(100) + '...')).toBeInTheDocument();
      expect(screen.getByText('Concept text k2')).toBeInTheDocument();
      expect(screen.getAllByText('safetyist').length).toBeGreaterThan(0);
      fireEvent.change(screen.getByDisplayValue('Sug'), { target: { value: 'New label' } });
      fireEvent.change(screen.getByDisplayValue('Sug desc'), { target: { value: 'New desc' } });
      const selects = document.querySelectorAll('.harvest-generated select');
      fireEvent.change(selects[0], { target: { value: 'skeptic' } });
      fireEvent.change(selects[1], { target: { value: 'Desires' } });
      expect(screen.getByDisplayValue('New label')).toBeInTheDocument();
      expect(screen.getByDisplayValue('New desc')).toBeInTheDocument();
      expect((selects[0] as HTMLSelectElement).value).toBe('skeptic');
      expect((selects[1] as HTMLSelectElement).value).toBe('Desires');
      expect(screen.getByText('CW')).toBeInTheDocument();
      fireEvent.click(screen.getAllByRole('checkbox')[0]);
      expect(headings()).toEqual(['New Concepts (1/2)']);
    });

    it('proposal and modification sections edit and toggle by index', () => {
      mountDebate({}, { transcript: [{ type: 'concluding', metadata: { synthesis: {
        taxonomy_proposals: [{ label: 'P1', description: 'd1', pov: 'skeptic', category: 'Beliefs', rationale: 'r1' }, { label: 'P2', description: 'd2', pov: 'safetyist', category: 'Beliefs', rationale: 'r2' }],
        taxonomy_modifications: [{ node_id: 'acc-b-1', modification_type: 'refine_description', suggested_change: 'chg', rationale: 'mr' }, { node_id: 'skp-b-1', modification_type: 'other_type', suggested_change: 'c2', rationale: 'mr2' }],
      } } }] });
      fireEvent.change(screen.getByDisplayValue('P1'), { target: { value: 'P1x' } });
      fireEvent.change(screen.getByDisplayValue('d2'), { target: { value: 'd2x' } });
      const sels = document.querySelectorAll('.harvest-proposal-edit select');
      fireEvent.change(sels[0], { target: { value: 'safetyist' } });
      fireEvent.change(sels[3], { target: { value: 'Intentions' } });
      expect(screen.getByDisplayValue('P1x')).toBeInTheDocument();
      expect(screen.getByDisplayValue('d2x')).toBeInTheDocument();
      expect((sels[0] as HTMLSelectElement).value).toBe('safetyist');
      expect((sels[3] as HTMLSelectElement).value).toBe('Intentions');
      const boxes = screen.getAllByRole('checkbox');
      fireEvent.click(boxes[0]); // proposal 0 off
      fireEvent.click(boxes[2]); // modification 0 off
      expect(headings()).toEqual(['New Node Proposals (1/2)', 'Node Modifications (1/2)']);
      expect(screen.getByText('other type')).toBeInTheDocument();
      expect(screen.getByText('mr2')).toBeInTheDocument();
    });
  });

  describe('AI generation', () => {
    const FENCED = (o: unknown) => '```json\n' + JSON.stringify(o) + '\n```';
    it('Generate Descriptions appears only when something checked still needs text', () => {
      mountDebate({ conflicts: [conflict('c1', { checked: false })] });
      expect(screen.queryByRole('button', { name: /Generate/ })).not.toBeInTheDocument();
      cleanup();
      mountDebate({ conflicts: [conflict('c1', { generatedLabel: 'x' })], steelmans: [steelman('s1', { proposedSteelman: 'p' })], concepts: [concept('k1', { suggestedLabel: 's' })] });
      expect(screen.queryByRole('button', { name: /Generate/ })).not.toBeInTheDocument();
      expect(applyBtn()).not.toBeDisabled();
    });

    it('while generation is needed Apply is disabled', () => {
      mountDebate({ conflicts: [conflict('c1')] });
      expect(screen.getByRole('button', { name: 'Generate Descriptions' })).toBeEnabled();
      expect(applyBtn()).toBeDisabled();
    });

    it('conflict generation: prompt, fenced/embedded JSON, real linked nodes kept, validation warnings, model precedence', async () => {
      h.debateState.debateModel = 'debate-model';
      api.generateText.mockResolvedValue({ text: 'Sure! ' + FENCED({ claim_label: 'Short', description: 'Short', linked_taxonomy_nodes: ['AI-INVENTED'] }) + ' trailing' });
      mountDebate({ conflicts: [conflict('c1', { bdiLayer: 'desire' })] });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Descriptions' }));
      await waitFor(() => expect(screen.getAllByDisplayValue('Short')).toHaveLength(2));
      const [prompt, model] = api.generateText.mock.calls[0];
      expect(model).toBe('debate-model');
      expect(prompt).toContain('Disagreement: "Point c1"');
      expect(prompt).toContain('BDI layer: desire');
      expect(prompt).toContain('accelerationist: for\nsafetyist: against');
      expect(prompt).toContain('Do NOT include linked_taxonomy_nodes or any node IDs.');
      expect(screen.getByText(/Label too short \(1 words, need 3\+\)/)).toBeInTheDocument();
      expect(screen.getByText('Description is identical to label')).toBeInTheDocument();
      expect(screen.getByText('Description too short')).toBeInTheDocument();
      expect(screen.queryByText(/AI-INVENTED/)).not.toBeInTheDocument();
      expect(screen.queryByText(/does not exist/)).not.toBeInTheDocument(); // real ids were kept
      expect(screen.queryByRole('button', { name: /Generate/ })).not.toBeInTheDocument(); // needsGeneration now false
    });

    it('conflict generation: stored model when the debate has none; empty BDI line; missing fields fall back to the verbatim text', async () => {
      api.generateText.mockResolvedValue({ text: '{"claim_label":"","description":""}' });
      mountDebate({ conflicts: [conflict('c1', { point: 'Fallback point', verbatim: 'A verbatim quote' })] });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Descriptions' }));
      await waitFor(() => expect(screen.getAllByDisplayValue('A verbatim quote').length).toBe(2));
      expect(api.generateText.mock.calls[0][1]).toBe('stored-model');
      expect(api.generateText.mock.calls[0][0]).not.toContain('BDI layer');
    });

    it('conflict generation failure records, falls back and warns; unparseable text counts as failure; the button label shows Generating... meanwhile', async () => {
      let resolve!: (v: unknown) => void;
      api.generateText.mockReturnValueOnce(new Promise(r => { resolve = r; })).mockResolvedValue({ text: 'not json at all' });
      mountDebate({ conflicts: [conflict('c1', { point: 'P one' }), conflict('c2', { point: 'P two' })] });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Descriptions' }));
      const busy = await screen.findByRole('button', { name: 'Generating...' });
      expect(busy).toBeDisabled();
      resolve({ text: '{"claim_label":"One two three","description":"A description long enough to pass"}' });
      await waitFor(() => expect(screen.getAllByText('AI generation failed — using fallback text')).toHaveLength(1));
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({
        type: 'system.error', component: 'harvest-dialog', level: 'error', message: 'AI conflict description generation failed',
      }));
      expect(screen.getByDisplayValue('One two three')).toBeInTheDocument();
      expect(screen.getAllByDisplayValue('P two')).toHaveLength(2); // fallback label and description
    });

    it('steelman condensation: prompt, quote stripping, validation warnings; failure falls back to 150 chars', async () => {
      api.generateText.mockResolvedValueOnce({ text: '  "Condensed risk text"  ' }).mockRejectedValueOnce(new Error('down'));
      const long = 'z'.repeat(300);
      mountDebate({ steelmans: [steelman('s1'), steelman('s2', { sourceExcerpt: long })] });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Descriptions' }));
      await waitFor(() => expect(screen.getByDisplayValue('Condensed risk text')).toBeInTheDocument());
      const prompt = api.generateText.mock.calls[0][0] as string;
      expect(prompt).toContain('from the accelerationist perspective');
      expect(prompt).toContain('Target node: "Target"');
      expect(prompt).toContain('Original argument by accelerationist:');
      expect(prompt).toContain('Return ONLY the condensed steelman text, no JSON, no quotes.');
      expect(screen.getByText(/Too short \(19 chars, min 50\)/)).toBeInTheDocument();
      expect(screen.getByDisplayValue('z'.repeat(150))).toBeInTheDocument();
      expect(screen.getByText('AI condensation failed — using truncated original')).toBeInTheDocument();
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'AI steelman condensation failed' }));
    });

    it('concept proposals: prompt per POV, parsed fields, category fallback, existing-label warning; failure keeps text', async () => {
      api.generateText
        .mockResolvedValueOnce({ text: FENCED({ label: 'Saf belief', description: 'A Belief within safetyist discourse that matters.\nEncompasses: x\nExcludes: y', category: '' }) })
        .mockResolvedValueOnce({ text: FENCED({ label: '', description: '' }) })
        .mockRejectedValueOnce(new Error('x'));
      mountDebate({ concepts: [concept('k1'), concept('k2', { suggestedPov: 'situations', suggestedCategory: 'Intentions', text: 'q'.repeat(60) }), concept('k3', { text: 'fail text '.repeat(10) })] });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Descriptions' }));
      await waitFor(() => expect(screen.getAllByText('Label:').length + screen.getAllByText(/Label:/).length).toBeGreaterThan(0));
      await waitFor(() => expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'AI concept proposal generation failed' })));
      const prompts = api.generateText.mock.calls.map(c => c[0] as string);
      expect(prompts[0]).toContain('Concept: "Concept text k1"');
      expect(prompts[0]).toContain('Speaker POV: safetyist');
      expect(prompts[0]).toContain('A Belief / A Desire / An Intention within safetyist discourse that [differentia].');
      expect(prompts[1]).toContain('A situation that [differentia].');
      expect(screen.getByDisplayValue('Saf belief')).toBeInTheDocument();
      expect(screen.getByText('Label "Saf belief" already exists in taxonomy')).toBeInTheDocument();
      expect(screen.getByDisplayValue('q'.repeat(40))).toBeInTheDocument(); // empty label → text.slice(0,40)
      expect(screen.getByText('AI generation failed')).toBeInTheDocument();
    });

    it('all three generators run from one click and only for checked, not-yet-generated items', async () => {
      api.generateText.mockResolvedValue({ text: '{"claim_label":"A b c","description":"Long enough description here","label":"A b c","category":"Beliefs"}' });
      mountDebate({ conflicts: [conflict('c1'), conflict('c2', { checked: false })], steelmans: [steelman('s1', { checked: false })], concepts: [concept('k1')] });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Descriptions' }));
      await waitFor(() => expect(api.generateText).toHaveBeenCalledTimes(2));
    });
  });

  describe('apply', () => {
    const applyAll = async () => { fireEvent.click(applyBtn()); };

    it('applies every item type in order, builds the manifest, saves it and shows the summary', async () => {
      api.harvestCreateConflict.mockResolvedValue(undefined);
      api.harvestUpdateSteelman.mockResolvedValue(undefined);
      api.harvestAddVerdict.mockResolvedValue(undefined);
      api.harvestQueueConcept.mockResolvedValue(undefined);
      const order: string[] = [];
      for (const [k, f] of Object.entries(api)) if (k !== 'generateText' && k !== 'harvestSaveManifest') f.mockImplementation(async () => { order.push(k); });
      mountDebate({
        conflicts: [conflict('c1', { generatedLabel: 'Conf label here', generatedDescription: 'Conf desc' })],
        steelmans: [steelman('s1', { proposedSteelman: 'Steel text', attackerPov: 'skeptic' })],
        verdicts: [verdict('v1', { targetConflictId: 'existing-slug' }), verdict('v2', { conflict: 'Some Conflict!', criterion: 'c', whatWouldChange: 'w' })],
        concepts: [concept('k1', { suggestedLabel: 'Concept lbl', suggestedDescription: 'cd', suggestedPov: 'skeptic', suggestedCategory: 'Beliefs' })],
      }, { transcript: [{ type: 'concluding', metadata: { synthesis: { taxonomy_modifications: [{ node_id: 'acc-b-1', modification_type: 'refine_description', suggested_change: 'New acc text', rationale: 'because' }] } } }] });
      await applyAll();
      expect(await screen.findByText('Applied 6 items.')).toBeInTheDocument();
      expect(order).toEqual(['harvestCreateConflict', 'harvestUpdateSteelman', 'harvestAddVerdict', 'harvestAddVerdict', 'harvestQueueConcept']);
      const conf = api.harvestCreateConflict.mock.calls[0][0];
      expect(conf).toMatchObject({
        claim_id: 'conflict-conf-label-here-debate-1', claim_label: 'Conf label here', description: 'Conf desc', status: 'open',
        linked_taxonomy_nodes: ['acc-b-1', 'saf-b-1'], source: 'debate-harvest', source_debate_id: 'debate-12345678-xyz',
      });
      expect(conf.instances).toEqual([
        expect.objectContaining({ doc_id: 'debate:debate-12345678-xyz', stance: 'supports', assertion: 'for' }),
        expect.objectContaining({ stance: 'disputes', assertion: 'against' }),
      ]);
      expect(conf.instances[0].date_flagged).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(api.harvestUpdateSteelman).toHaveBeenCalledWith('saf-b-1', 'skeptic', 'Steel text');
      expect(api.harvestAddVerdict.mock.calls[0][0]).toBe('existing-slug');
      expect(api.harvestAddVerdict.mock.calls[1][0]).toBe('conflict-some-conflict-debate-1');
      expect(api.harvestAddVerdict.mock.calls[0][1]).toMatchObject({ prevails: 'C1', criterion: 'evidence_weight', rationale: 'Because', what_would_change_this: 'New data', source_debate_id: 'debate-12345678-xyz' });
      expect(api.harvestQueueConcept).toHaveBeenCalledWith({
        label: 'Concept lbl', description: 'cd', suggested_pov: 'skeptic', suggested_category: 'Beliefs',
        source_debate_id: 'debate-12345678-xyz', evidence: 'Concept text k1',
      });
      const tax = h.tax as { updatePovNode: ReturnType<typeof vi.fn> };
      expect(tax.updatePovNode).toHaveBeenCalledWith('accelerationist', 'acc-b-1', { description: 'New acc text' }, { source: 'debate_reflection', debateId: 'debate-12345678-xyz', reason: 'because' });
      expect(h.regen).toHaveBeenCalledWith('accelerationist', 'acc-b-1', 'New acc text', tax.updatePovNode);
      const manifest = api.harvestSaveManifest.mock.calls[0][0];
      expect(manifest).toMatchObject({ debate_id: 'debate-12345678-xyz', debate_title: 'Pause debate' });
      expect(manifest.items).toEqual([
        { type: 'conflict', action: 'created', id: 'conflict-conf-label-here-debate-1', status: 'applied' },
        { type: 'steelman', action: 'updated', id: 'saf-b-1:from_skeptic', status: 'applied' },
        { type: 'verdict', action: 'updated', id: 'existing-slug', status: 'applied' },
        { type: 'verdict', action: 'updated', id: 'conflict-some-conflict-debate-1', status: 'applied' },
        { type: 'concept', action: 'queued', id: 'Concept lbl', status: 'applied' },
        { type: 'modification', action: 'updated', id: 'acc-b-1', status: 'applied' },
      ]);
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'harvest.start', data: { debate_id: 'debate-12345678-xyz', conflicts: 1, steelmans: 1, debate_refs: 0, verdicts: 2, concepts: 1 } }));
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'harvest.complete', level: 'info', data: { debate_id: 'debate-12345678-xyz', applied: 6, failed: 0, manifest_items: 6 } }));
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows Applying... and disables Apply while the sequence runs', async () => {
      let resolve!: () => void;
      api.harvestCreateConflict.mockReturnValue(new Promise<void>(r => { resolve = r; }));
      mountDebate({ conflicts: [conflict('c1', { generatedLabel: 'A b c', generatedDescription: 'd' })] });
      await applyAll();
      const busy = await screen.findByRole('button', { name: 'Applying...' });
      expect(busy).toBeDisabled();
      resolve();
      expect(await screen.findByText(/^Applied 1 items\.$/)).toBeInTheDocument();
    });

    it('API failures are recorded per item and counted as failed; unchecked items count as failed too', async () => {
      api.harvestCreateConflict.mockRejectedValue(new Error('c fail'));
      api.harvestUpdateSteelman.mockRejectedValue(new Error('s fail'));
      api.harvestAddVerdict.mockRejectedValue(new Error('v fail'));
      api.harvestQueueConcept.mockRejectedValue(new Error('k fail'));
      mountDebate({
        conflicts: [conflict('c1', { generatedLabel: 'L1 l l', generatedDescription: 'd' }), conflict('c2', { checked: false, generatedLabel: 'x' })],
        steelmans: [steelman('s1', { proposedSteelman: 'p' }), steelman('s2', { proposedSteelman: '', checked: false })],
        verdicts: [verdict('v1')],
        concepts: [concept('k1', { suggestedLabel: 'K' }), concept('k2', { suggestedLabel: '', checked: false })],
      });
      await applyAll();
      await waitFor(() => expect(document.querySelector('.harvest-result-summary')?.textContent ?? document.body.textContent).toBe('Applied 0 items, 7 failed.'));
      const msgs = h.record.mock.calls.map(c => c[0].message);
      expect(msgs).toEqual(expect.arrayContaining([
        expect.stringMatching(/^Failed to create conflict conflict-l1-l-l-debate-1/),
        'Failed to update steelman for saf-b-1',
        expect.stringMatching(/^Failed to add verdict for conflict-conflict-v1-/),
        'Failed to queue concept k1',
      ]));
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'harvest.complete', level: 'warn' }));
      const items = api.harvestSaveManifest.mock.calls[0][0].items;
      expect(items.map((i: { status: string }) => i.status)).toEqual(Array(7).fill('rejected'));
      expect(items[1]).toEqual({ type: 'conflict', action: 'created', id: 'c2', status: 'rejected' });
      expect(items[2]).toEqual({ type: 'steelman', action: 'updated', id: 'saf-b-1', status: 'rejected' });
      expect(items[6]).toEqual({ type: 'concept', action: 'queued', id: 'k2', status: 'rejected' });
    });

    it('modification: only refine_description with a change is applied; first POV holding the node; unknown node still counts as applied', async () => {
      mountDebate({}, { transcript: [{ type: 'concluding', metadata: { synthesis: { taxonomy_modifications: [
        { node_id: 'skp-b-1', modification_type: 'refine_description', suggested_change: 'S new', rationale: 'r' },
        { node_id: 'ghost', modification_type: 'refine_description', suggested_change: 'G', rationale: 'r' },
        { node_id: 'acc-b-1', modification_type: 'merge', suggested_change: 'x', rationale: 'r' },
        { node_id: 'acc-b-1', modification_type: 'refine_description', suggested_change: '', rationale: 'r' },
      ] } } }] });
      await applyAll();
      expect(await screen.findByText('Applied 2 items, 2 failed.')).toBeInTheDocument();
      const tax = h.tax as { updatePovNode: ReturnType<typeof vi.fn> };
      expect(tax.updatePovNode).toHaveBeenCalledTimes(1);
      expect(tax.updatePovNode).toHaveBeenCalledWith('skeptic', 'skp-b-1', { description: 'S new' }, expect.anything());
      expect(h.regen).toHaveBeenCalledTimes(1);
      const items = api.harvestSaveManifest.mock.calls[0][0].items;
      expect(items.map((i: { id: string; status: string }) => `${i.id}:${i.status}`)).toEqual(['skp-b-1:applied', 'ghost:applied', 'acc-b-1:rejected', 'acc-b-1:rejected']);
    });

    it('a throwing store update records and rejects the modification', async () => {
      (h.tax as { updatePovNode: ReturnType<typeof vi.fn> }).updatePovNode.mockImplementation(() => { throw new Error('store broke'); });
      mountDebate({}, { transcript: [{ type: 'concluding', metadata: { synthesis: { taxonomy_modifications: [{ node_id: 'acc-b-1', modification_type: 'refine_description', suggested_change: 'x', rationale: 'r' }] } } }] });
      await applyAll();
      expect(await screen.findByText('Applied 0 items, 1 failed.')).toBeInTheDocument();
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'Failed to apply modification to acc-b-1' }));
      expect(h.regen).not.toHaveBeenCalled();
    });

    it('conflict slug falls back to the verbatim text when no label was generated (never reached for unchecked)', async () => {
      api.harvestCreateConflict.mockResolvedValue(undefined);
      mountDebate({ conflicts: [conflict('c1', { generatedLabel: 'x', verbatim: 'V', generatedDescription: '' })] });
      await applyAll();
      await screen.findByText(/^Applied 1 items\.$/);
      expect(api.harvestCreateConflict.mock.calls[0][0]).toMatchObject({ claim_label: 'x', description: 'V' });
    });

    it('file mode (no active debate): Apply does nothing', async () => {
      mount({ fileData: { conflicts: [conflict('c1', { generatedLabel: 'a b c', generatedDescription: 'd' })] } });
      await applyAll();
      expect(api.harvestCreateConflict).not.toHaveBeenCalled();
      expect(api.harvestSaveManifest).not.toHaveBeenCalled();
      expect(screen.queryByText(/^Applied/)).not.toBeInTheDocument();
    });

    it('result view replaces the sections', async () => {
      api.harvestCreateConflict.mockResolvedValue(undefined);
      mountDebate({ conflicts: [conflict('c1', { generatedLabel: 'a b c', generatedDescription: 'd' })] });
      await applyAll();
      await screen.findByText(/^Applied/);
      expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
      expect(within(document.querySelector('.harvest-result') as HTMLElement).getAllByRole('button')).toHaveLength(1);
    });
  });
  // #6755 mutation-gate pins (t/1587): exact failure records and manifest rows, class hooks, row isolation, truncation edges.
  describe('#6755 pins', () => {
    it('a failed conflict create and a failed steelman update record exact error events and a rejected created-conflict row', async () => {
      const err = new TypeError('c fail');
      api.harvestCreateConflict.mockRejectedValue(err);
      const sErr = new RangeError('s fail');
      api.harvestUpdateSteelman.mockRejectedValue(sErr);
      mountDebate({
        conflicts: [conflict('c1', { generatedLabel: 'L1 l l', generatedDescription: 'd' })],
        steelmans: [steelman('s1', { proposedSteelman: 'p' })],
      });
      fireEvent.click(applyBtn());
      await waitFor(() => expect(api.harvestSaveManifest).toHaveBeenCalled());
      expect(h.record).toHaveBeenCalledWith({
        type: 'system.error', component: 'harvest-dialog', level: 'error', message: 'Failed to create conflict conflict-l1-l-l-debate-1',
        error: { name: 'TypeError', message: String(err), stack: err.stack },
      });
      expect(h.record).toHaveBeenCalledWith({
        type: 'system.error', component: 'harvest-dialog', level: 'error', message: 'Failed to update steelman for saf-b-1',
        error: { name: 'RangeError', message: String(sErr), stack: sErr.stack },
      });
      expect(api.harvestSaveManifest.mock.calls[0][0].items[0]).toEqual({ type: 'conflict', action: 'created', id: 'conflict-l1-l-l-debate-1', status: 'rejected' });
    });

    it('a nameless concept-queue rejection records the Error name fallback', async () => {
      api.harvestQueueConcept.mockRejectedValue({ message: 'plain' });
      mountDebate({ concepts: [concept('k1', { suggestedLabel: 'K' })] });
      fireEvent.click(applyBtn());
      await waitFor(() => expect(api.harvestSaveManifest).toHaveBeenCalled());
      expect(h.record).toHaveBeenCalledWith({
        type: 'system.error', component: 'harvest-dialog', level: 'error', message: 'Failed to queue concept k1',
        error: { name: 'Error', message: String({ message: 'plain' }), stack: undefined },
      });
    });

    it('sections carry their class hooks and the rationale / concession score lines', () => {
      const hist = (type: string, debate: string) => ({ concession_type: type, debate_id: debate, bdi_impact: 'belief', text: `t-${type}`, speaker: 'sp', conceded_to: 'ct' });
      (h.tax.skeptic as { nodes: unknown[] }).nodes.push(node('skp-q', 'Label skp-q', { concession_history: [hist('full', 'd1'), hist('full', 'd2'), hist('full', 'd3')] }));
      mountDebate({ conflicts: [conflict('c1')] }, { transcript: [{ type: 'concluding', metadata: { synthesis: {
        taxonomy_proposals: [{ label: 'P1', description: 'd1', pov: 'skeptic', category: 'Beliefs', rationale: 'because r1' }],
        taxonomy_modifications: [{ node_id: 'acc-b-1', modification_type: 'refine_description', suggested_change: 'chg', rationale: 'mr' }],
      } } }] });
      expect(document.querySelectorAll('div.harvest-section')).toHaveLength(4); // conflicts, proposals, modifications, concessions
      expect(document.querySelector('.harvest-proposal-rationale')!.textContent).toBe('Rationale: because r1');
      expect(document.querySelector('.harvest-concession-score')!.textContent).toMatch(/^\s*Weighted score: 3\.0 \/ 3 across 3 debates\s*$/);
    });

    it('an item is marked checked only while it is checked (concession row)', () => {
      const hist = (type: string, debate: string) => ({ concession_type: type, debate_id: debate, bdi_impact: 'belief', text: `t-${type}`, speaker: 'sp', conceded_to: 'ct' });
      (h.tax.skeptic as { nodes: unknown[] }).nodes.push(node('skp-q', 'Label skp-q', { concession_history: [hist('full', 'd1'), hist('full', 'd2'), hist('full', 'd3')] }));
      mountDebate();
        tickRows();
      const row = () => document.querySelector('.harvest-section .harvest-item') as HTMLElement;
      expect(row().className).toBe('harvest-item harvest-item-checked');
      fireEvent.click(screen.getAllByRole('checkbox')[0]);
      expect(row().className.trim()).toBe('harvest-item');
      expect(row().className).not.toContain('harvest-item-checked');
    });

    it('a concession text of exactly 120 characters and a node description of exactly 150 are not truncated', () => {
      const exact = 'y'.repeat(120);
      const hist = (type: string, debate: string, extra: Record<string, unknown> = {}) => ({ concession_type: type, debate_id: debate, bdi_impact: 'belief', text: `t-${type}`, speaker: 'sp', conceded_to: 'ct', ...extra });
      (h.tax.accelerationist as { nodes: unknown[] }).nodes.push(node('acc-c', 'Acc concession', { description: 'z'.repeat(150), concession_history: [hist('full', 'd1', { text: exact }), hist('full', 'd2'), hist('full', 'd2')] }));
      mountDebate();
      expect(document.querySelector('.harvest-concession-text')!.textContent).toBe(`"${exact}"`);
      expect(document.querySelector('.harvest-concession-node')!.textContent).toContain(`: ${'z'.repeat(150)}`);
      expect(document.querySelector('.harvest-concession-node')!.textContent).not.toContain('...');
    });

    it('editing one conflict label leaves the other conflict label alone', () => {
      mountDebate({ conflicts: [conflict('c1', { generatedLabel: 'First label', generatedDescription: 'd1' }), conflict('c2', { generatedLabel: 'Second label', generatedDescription: 'd2' })] });
      fireEvent.change(screen.getByDisplayValue('First label'), { target: { value: 'First edited' } });
      expect(screen.getByDisplayValue('First edited')).toBeInTheDocument();
      expect(screen.getByDisplayValue('Second label')).toBeInTheDocument();
    });

    it('items without warnings render no warnings container', () => {
      mountDebate({ conflicts: [conflict('c1')], steelmans: [steelman('s1')], concepts: [concept('k1')] });
      expect(document.querySelector('.harvest-warnings')).toBeNull();
    });

    it('file mode logs the candidate counts with its exact message', () => {
      extract({});
      mount({ fileData: { conflicts: [], steelmans: [], verdicts: [], concepts: [] } });
      expect(console.log).toHaveBeenCalledWith('[HarvestDialog] File mode — setting:', 0, 'conflicts,', 0, 'steelmans,', 0, 'verdicts,', 0, 'concepts');
    });
  });
});
