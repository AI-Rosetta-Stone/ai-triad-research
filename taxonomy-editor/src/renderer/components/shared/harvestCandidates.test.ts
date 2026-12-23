// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';

const ext = vi.hoisted(() => ({ conflicts: vi.fn(), steelmans: vi.fn(), verdicts: vi.fn(), concepts: vi.fn() }));
vi.mock('../../utils/harvestUtils', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  extractConflictCandidates: ext.conflicts,
  extractSteelmanCandidates: ext.steelmans,
  extractVerdictCandidates: ext.verdicts,
  extractConceptCandidates: ext.concepts,
}));

import {
  CONCESSION_THRESHOLD, applyQbafPreuncheck, buildConcessionCandidates, checkedItemCount, collectAllNodeIds,
  collectExistingLabels, debateCandidates, fileCandidates, needsGenerationFor, nodeLabelFor, nothingToHarvest,
  parseSynthesisMetadata,
} from './harvestCandidates';

type Any = any;
const node = (id: string, label = `L-${id}`, over: Record<string, unknown> = {}) => ({ id, label, description: `D-${id}`, ...over });
const rec = (type: string, debate: string, bdi = 'belief') => ({ concession_type: type, debate_id: debate, bdi_impact: bdi, text: `t-${type}`, speaker: 'sp', conceded_to: 'ct' });
const tax = (over: Record<string, unknown> = {}): Any => ({
  accelerationist: { nodes: [node('acc-1', 'Acc One')] },
  safetyist: { nodes: [node('saf-1', 'Saf One'), node('saf-old', 'Old One', { superseded_by: 'saf-1' })] },
  skeptic: { nodes: [node('skp-1', 'Skp One')] },
  situations: { nodes: [node('sit-1', 'Sit One')] },
  supersededNodes: { accelerationist: [], safetyist: [], skeptic: [] },
  ...over,
});
const ck = (checked: boolean, extra: Record<string, unknown> = {}) => ({ checked, ...extra });

describe('harvestCandidates (t/1587)', () => {
  beforeEach(() => { for (const f of Object.values(ext)) f.mockReset().mockReturnValue([]); });

  it('CONCESSION_THRESHOLD is 3', () => { expect(CONCESSION_THRESHOLD).toBe(3); });

  describe('node lookups', () => {
    it('nodeLabelFor: POV (incl. superseded), situation, unknown, and an empty situation label', () => {
      const s = tax();
      expect(nodeLabelFor(s, 'acc-1')).toBe('Acc One');
      expect(nodeLabelFor(s, 'saf-old')).toBe('Old One');
      expect(nodeLabelFor(s, 'sit-1')).toBe('Sit One');
      expect(nodeLabelFor(s, 'nope')).toBeNull();
      expect(nodeLabelFor(tax({ situations: { nodes: [node('sit-1', '')] } }), 'sit-1')).toBeNull();
      expect(nodeLabelFor(tax({ situations: null }), 'nope')).toBeNull();
    });
    it('collectAllNodeIds: every POV id plus situations; tolerates a missing situations file', () => {
      expect([...collectAllNodeIds(tax())].sort()).toEqual(['acc-1', 'saf-1', 'saf-old', 'sit-1', 'skp-1']);
      expect([...collectAllNodeIds(tax({ situations: undefined }))].sort()).toEqual(['acc-1', 'saf-1', 'saf-old', 'skp-1']);
    });
    it('collectExistingLabels: lower-cased labels of POV and situation nodes; tolerates missing files', () => {
      expect([...collectExistingLabels(tax())].sort()).toEqual(['acc one', 'old one', 'saf one', 'sit one', 'skp one']);
      expect([...collectExistingLabels(tax({ skeptic: null, situations: null }))].sort()).toEqual(['acc one', 'old one', 'saf one']);
    });
  });

  describe('buildConcessionCandidates', () => {
    const withHist = (history: unknown, pov = 'skeptic') => tax({ [pov]: { nodes: [node('n1', 'N1', { concession_history: history })] } });
    const full = (n: number, debates = n) => Array.from({ length: n }, (_, i) => rec('full', `d${i % debates}`));
    it('threshold edges: 2.5 no, 3.0 yes (qualify); 4.0 qualify, 4.5 weaken, 5.5 weaken, 6.0 retire', () => {
      expect(buildConcessionCandidates(withHist([...full(2), rec('conditional', 'd3')]))).toEqual([]);
      const mk = (full_: number, cond: number) => [...full(full_), ...Array.from({ length: cond }, (_, i) => rec('conditional', `c${i}`))];
      expect(buildConcessionCandidates(withHist(mk(3, 0)))[0].updateType).toBe('qualify');
      expect(buildConcessionCandidates(withHist(mk(4, 0)))[0].updateType).toBe('qualify');
      expect(buildConcessionCandidates(withHist(mk(4, 1)))[0].updateType).toBe('weaken');   // 4.5
      expect(buildConcessionCandidates(withHist(mk(5, 1)))[0].updateType).toBe('weaken');   // 5.5
      expect(buildConcessionCandidates(withHist(mk(6, 0)))[0].updateType).toBe('retire');   // 6.0
      expect(buildConcessionCandidates(withHist(mk(5, 2)))[0].updateType).toBe('retire');   // 6.0 via conditional
    });
    it('needs two distinct debates; tactical and unknown types weigh nothing', () => {
      expect(buildConcessionCandidates(withHist(full(4, 1)))).toEqual([]);
      expect(buildConcessionCandidates(withHist(full(3, 2)))).toHaveLength(1);
      expect(buildConcessionCandidates(withHist([...full(2), rec('tactical', 'x'), rec('tactical', 'y'), rec('bogus', 'z')]))).toEqual([]);
    });
    it('maps the node, evidence, top BDI layer and sequential ids across POVs; skips empty, non-array and missing files', () => {
      const hist = [rec('full', 'd1', 'desire'), rec('full', 'd2', 'intention'), rec('full', 'd3', 'intention')];
      const s = tax({
        accelerationist: { nodes: [node('a1', 'A1', { concession_history: hist })] },
        safetyist: null,
        skeptic: { nodes: [node('s0', 'S0', { concession_history: [] }), node('s1', 'S1', { concession_history: 'x' }), node('s2', 'S2', { concession_history: hist })] },
      });
      const out = buildConcessionCandidates(s);
      expect(out.map(c => c.id)).toEqual(['hc-0', 'hc-1']);
      expect(out.map(c => c.nodeId)).toEqual(['a1', 's2']);
      expect(out[0]).toEqual({
        id: 'hc-0', nodeId: 'a1', nodeLabel: 'A1', nodeDescription: 'D-a1', updateType: 'qualify', bdiLayer: 'intention',
        weightedScore: 3, distinctDebates: 3, checked: true,
        concessions: hist.map(r => ({ text: r.text, speaker: 'sp', concededTo: 'ct', debateId: r.debate_id, type: 'full' })),
      });
    });
    it('weights: full 1, conditional 0.5, tactical 0 (exact weighted scores)', () => {
      const h = [rec('full', 'd1'), rec('full', 'd2'), rec('full', 'd3'), rec('conditional', 'd4'), rec('tactical', 'd5'), rec('tactical', 'd6')];
      expect(buildConcessionCandidates(withHist(h))[0].weightedScore).toBe(3.5);
      expect(buildConcessionCandidates(withHist(h))[0].distinctDebates).toBe(6);
    });
    it('a pov file with no nodes array is skipped', () => {
      expect(buildConcessionCandidates(tax({ accelerationist: {}, safetyist: { nodes: undefined }, skeptic: { nodes: [] } }))).toEqual([]);
    });
  });

  describe('parseSynthesisMetadata', () => {
    const label = (id: string) => (id === 'known' ? 'Known label' : null);
    it('maps proposals and modifications with their defaults', () => {
      const out = parseSynthesisMetadata({
        taxonomy_proposals: [{ label: 'L', description: 'D', pov: 'skeptic', category: 'Desires', rationale: 'R', source_claims: ['C1'] }, {}],
        taxonomy_modifications: [{ node_id: 'known', modification_type: 'm', suggested_change: 's', rationale: 'r', source_claims: ['C2'] }, { node_id: 'unk' }, {}],
      }, label);
      expect(out.proposals).toEqual([
        { id: 'hp-0', label: 'L', description: 'D', pov: 'skeptic', category: 'Desires', rationale: 'R', sourceClaims: ['C1'], checked: true },
        { id: 'hp-1', label: '', description: '', pov: 'situations', category: 'Intentions', rationale: '', sourceClaims: [], checked: true },
      ]);
      expect(out.modifications).toEqual([
        { id: 'hm-0', nodeId: 'known', nodeLabel: 'Known label', modificationType: 'm', suggestedChange: 's', rationale: 'r', sourceClaims: ['C2'], checked: true },
        { id: 'hm-1', nodeId: 'unk', nodeLabel: 'unk', modificationType: 'refine_description', suggestedChange: '', rationale: '', sourceClaims: [], checked: true },
        { id: 'hm-2', nodeId: '', nodeLabel: undefined, modificationType: 'refine_description', suggestedChange: '', rationale: '', sourceClaims: [], checked: true },
      ]);
    });
    it('non-array lists and missing keys give empty lists', () => {
      expect(parseSynthesisMetadata({ taxonomy_proposals: 'x', taxonomy_modifications: {} }, label)).toEqual({ proposals: [], modifications: [] });
      expect(parseSynthesisMetadata({}, label)).toEqual({ proposals: [], modifications: [] });
    });
  });

  describe('applyQbafPreuncheck', () => {
    const an = (refs: string[], s?: number | null) => ({ taxonomy_refs: refs, computed_strength: s }) as Any;
    const c = (linked: string[]) => ({ linkedNodes: linked, checked: true }) as Any;
    it('unchecks below 0.7 only; 0.7 exactly stays; unrelated items default to 0.5 and are unchecked', () => {
      const items = [c(['a']), c(['b']), c(['c']), c(['zz'])];
      applyQbafPreuncheck(items, [an(['a'], 0.69), an(['b'], 0.7), an(['c'], 0.9), an(['c'], 0.5)]);
      expect(items.map(i => i.checked)).toEqual([false, true, true, false]);
    });
    it('a related node with no strength counts as 0.5; the average is over related nodes only', () => {
      const items = [c(['a']), c(['b'])];
      applyQbafPreuncheck(items, [an(['a'], null), an(['a'], undefined), an(['b'], 1), an(['b'], 0.4), an(['x'], 0)]);
      expect(items.map(i => i.checked)).toEqual([false, true]); // a: 0.5; b: 0.7
    });
    it('the 0.5 default for a missing strength is exact: (0.5 + 0.85) / 2 < 0.7, (0.5 + 0.9) / 2 is not', () => {
      const items = [c(['a']), c(['b'])];
      applyQbafPreuncheck(items, [an(['a'], null), an(['a'], 0.85), an(['b'], null), an(['b'], 0.9)]);
      expect(items.map(i => i.checked)).toEqual([false, true]);
    });
    it('matches any of the linked nodes', () => {
      const items = [c(['p', 'q'])];
      applyQbafPreuncheck(items, [an(['q'], 0.95)]);
      expect(items[0].checked).toBe(true);
    });
    it('leaves already-unchecked items unchecked and never checks anything', () => {
      const items = [{ linkedNodes: ['a'], checked: false }] as Any[];
      applyQbafPreuncheck(items, [an(['a'], 1)]);
      expect(items[0].checked).toBe(false);
    });
  });

  describe('fileCandidates', () => {
    it('returns the four lists, defaulting each to empty', () => {
      expect(fileCandidates({})).toEqual({ conflicts: [], steelmans: [], verdicts: [], concepts: [] });
      const c = [1], s = [2], v = [3], k = [4];
      expect(fileCandidates({ conflicts: c, steelmans: s, verdicts: v, concepts: k, other: 5 })).toEqual({ conflicts: c, steelmans: s, verdicts: v, concepts: k });
    });
  });

  describe('debateCandidates', () => {
    const debate = (over: Record<string, unknown> = {}): Any => ({ id: 'd', transcript: [], ...over });
    const label = () => null;
    it('calls the extractors with the debate (and label lookup / node ids) and returns their lists', () => {
      const ids = new Set(['x']);
      ext.conflicts.mockReturnValue(['C']); ext.steelmans.mockReturnValue([]); ext.verdicts.mockReturnValue(['V']); ext.concepts.mockReturnValue(['K']);
      const d = debate();
      const out = debateCandidates(d, tax(), label, ids, false, BUILTIN_AI_CONTEXT);
      expect(ext.conflicts).toHaveBeenCalledWith(d);
      expect(ext.steelmans).toHaveBeenCalledWith(d, label, BUILTIN_AI_CONTEXT);
      expect(ext.verdicts).toHaveBeenCalledWith(d);
      expect(ext.concepts).toHaveBeenCalledWith(d, ids, BUILTIN_AI_CONTEXT);
      expect(out).toEqual({ conflicts: ['C'], steelmans: [], verdicts: ['V'], concepts: ['K'], concessionUpdates: [], synthesis: null });
    });
    it('pre-unchecks only when QBAF is on and some node has a strength', () => {
      const an = { nodes: [{ taxonomy_refs: ['a'], computed_strength: 0.1 }] };
      const mk = () => [{ linkedNodes: ['a'], checked: true }];
      ext.conflicts.mockReturnValue(mk());
      expect(debateCandidates(debate({ argument_network: an }), tax(), label, new Set(), true, BUILTIN_AI_CONTEXT).conflicts[0].checked).toBe(false);
      ext.conflicts.mockReturnValue(mk());
      expect(debateCandidates(debate({ argument_network: an }), tax(), label, new Set(), false, BUILTIN_AI_CONTEXT).conflicts[0].checked).toBe(true);
      ext.conflicts.mockReturnValue(mk());
      const noStrength = { nodes: [{ taxonomy_refs: ['a'], computed_strength: null }] };
      expect(debateCandidates(debate({ argument_network: noStrength }), tax(), label, new Set(), true, BUILTIN_AI_CONTEXT).conflicts[0].checked).toBe(true);
      ext.conflicts.mockReturnValue(mk());
      expect(debateCandidates(debate(), tax(), label, new Set(), true, BUILTIN_AI_CONTEXT).conflicts[0].checked).toBe(true);
    });
    it('rewrites a superseded steelman target to its survivor and relabels it; live targets are kept', () => {
      ext.steelmans.mockReturnValue([{ targetNodeId: 'saf-old', targetNodeLabel: 'Old' }, { targetNodeId: 'acc-1', targetNodeLabel: 'Live' }]);
      const out = debateCandidates(debate(), tax(), (id) => (id === 'saf-1' ? 'Survivor' : null), new Set(), false, BUILTIN_AI_CONTEXT);
      expect(out.steelmans).toEqual([{ targetNodeId: 'saf-1', targetNodeLabel: 'Survivor' }, { targetNodeId: 'acc-1', targetNodeLabel: 'Live' }]);
      const out2 = debateCandidates(debate(), tax(), () => null, new Set(), false, BUILTIN_AI_CONTEXT);
      expect(out2.steelmans[0]).toEqual({ targetNodeId: 'saf-1', targetNodeLabel: 'saf-1' });
    });
    it('parses the synthesis of the concluding entry; no entry or no synthesis gives null', () => {
      const t = [{ type: 'opening', metadata: { synthesis: { taxonomy_proposals: [{ label: 'WRONG' }] } } }, { type: 'concluding', metadata: { synthesis: { taxonomy_proposals: [{ label: 'P' }] } } }];
      expect(debateCandidates(debate({ transcript: t }), tax(), label, new Set(), false, BUILTIN_AI_CONTEXT).synthesis?.proposals[0].label).toBe('P');
      expect(debateCandidates(debate({ transcript: [{ type: 'concluding', metadata: {} }] }), tax(), label, new Set(), false, BUILTIN_AI_CONTEXT).synthesis).toBeNull();
      expect(debateCandidates(debate({ transcript: [{ type: 'concluding' }] }), tax(), label, new Set(), false, BUILTIN_AI_CONTEXT).synthesis).toBeNull();
    });
    it('includes the concession candidates of the taxonomy', () => {
      const hist = [rec('full', 'd1'), rec('full', 'd2'), rec('full', 'd3')];
      const s = tax({ skeptic: { nodes: [node('s1', 'S1', { concession_history: hist })] } });
      expect(debateCandidates(debate(), s, label, new Set(), false, BUILTIN_AI_CONTEXT).concessionUpdates.map(c => c.nodeId)).toEqual(['s1']);
    });
  });

  describe('summaries', () => {
    it('checkedItemCount sums the checked items of the five lists', () => {
      expect(checkedItemCount({ conflicts: [ck(true), ck(false)], steelmans: [ck(true)], verdicts: [ck(true), ck(true)], concepts: [ck(false)], modifications: [ck(true)] })).toBe(5);
      expect(checkedItemCount({ conflicts: [], steelmans: [], verdicts: [], concepts: [], modifications: [] })).toBe(0);
    });
    it('needsGenerationFor: any checked conflict / steelman / concept still missing its text', () => {
      const c = (checked: boolean, generatedLabel?: string) => ({ checked, generatedLabel }) as Any;
      const s = (checked: boolean, proposedSteelman = '') => ({ checked, proposedSteelman }) as Any;
      const k = (checked: boolean, suggestedLabel = '') => ({ checked, suggestedLabel }) as Any;
      expect(needsGenerationFor([], [], [])).toBe(false);
      expect(needsGenerationFor([c(true)], [], [])).toBe(true);
      expect(needsGenerationFor([c(true, 'x'), c(false)], [], [])).toBe(false);
      expect(needsGenerationFor([], [s(true)], [])).toBe(true);
      expect(needsGenerationFor([], [s(true, 'p'), s(false)], [])).toBe(false);
      expect(needsGenerationFor([], [], [k(true)])).toBe(true);
      expect(needsGenerationFor([], [], [k(true, 'l'), k(false)])).toBe(false);
    });
    it('nothingToHarvest: true only when every list is empty', () => {
      expect(nothingToHarvest({ a: [], b: [] })).toBe(true);
      expect(nothingToHarvest({ a: [], b: [1] })).toBe(false);
      expect(nothingToHarvest({})).toBe(true);
    });
  });
});
