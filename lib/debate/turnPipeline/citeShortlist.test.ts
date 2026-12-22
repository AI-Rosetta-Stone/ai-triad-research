import { describe, expect, it, vi, beforeEach } from 'vitest';

const cfg = vi.hoisted(() => ({ network: { cite_shortlist_enabled: 0, cite_shortlist_pov_nodes: 2, cite_shortlist_situation_nodes: 1 } as Record<string, number> }));
vi.mock('../phaseTransitions.js', () => ({ loadProvisionalWeights: () => cfg }));

import { selectCiteShortlist, citeStageInputWithShortlist } from './citeShortlist.js';
import type { StagePromptInput } from '../prompts.js';

const candidates = [
  { id: 'saf-beliefs-001', text: 'oversight regime licensing compute thresholds', situation: false },
  { id: 'saf-beliefs-002', text: 'pottery glazing technique', situation: false },
  { id: 'saf-desires-001', text: 'licensing regime accountability', situation: false },
  { id: 'saf-intentions-001', text: 'enforcement inspections licensing', situation: false },
  { id: 'sit-001', text: 'compute governance thresholds contested', situation: true },
  { id: 'sit-002', text: 'unrelated whale song', situation: true },
];
const draft = 'A licensing regime with compute thresholds needs oversight and enforcement inspections.';

describe('selectCiteShortlist (t/2851)', () => {
  it('keeps plan target_nodes and brief grounding ids, plus the top N by overlap, N situations separately', () => {
    const plan = JSON.stringify({ target_nodes: ['saf-beliefs-002'] });
    const brief = JSON.stringify({ items: [{ grounding: [{ node_id: 'sit-002' }] }] });
    const keep = selectCiteShortlist(candidates, draft, plan, brief, 2, 1);
    expect(keep.has('saf-beliefs-002')).toBe(true); // planned, though it matches nothing
    expect(keep.has('sit-002')).toBe(true);         // brief-grounded
    expect(keep.has('saf-beliefs-001')).toBe(true); // best overlap
    expect([...keep].filter(id => id.startsWith('saf-')).length).toBe(4 - 1); // planned + 2 ranked
    expect(keep.has('sit-001')).toBe(true);
  });
  it('tolerates unparseable JSON', () => {
    expect(selectCiteShortlist(candidates, draft, 'not json', '', 1, 0).size).toBe(1);
  });
});

describe('citeStageInputWithShortlist (t/2851)', () => {
  const capture = {
    render: (allow: ReadonlySet<string>) => `SHORT[${[...allow].sort().join(',')}]`,
    candidates, staticPrefix: '<VOCAB>', variableSuffix: '<INTERVENTION>', original: 'FULL<VOCAB><INTERVENTION>',
  };
  const stage = { taxonomyContext: 'FULL<VOCAB><INTERVENTION>COMMITMENTS', citeTaxonomy: capture } as unknown as StagePromptInput;
  const d = { draftJson: JSON.stringify({ statement: draft }), planJson: '{}', briefJson: '{}' };

  beforeEach(() => { cfg.network.cite_shortlist_enabled = 0; });

  it('is off by default: the stage input comes back unchanged', () => {
    expect(citeStageInputWithShortlist(stage, d)).toBe(stage);
  });
  it('when on, puts the vocabulary first, then the shortlist, and keeps the parts after the block', () => {
    cfg.network.cite_shortlist_enabled = 1;
    const out = citeStageInputWithShortlist(stage, d);
    expect(out.taxonomyContext.startsWith('<VOCAB>SHORT[')).toBe(true);
    expect(out.taxonomyContext.endsWith('<INTERVENTION>COMMITMENTS')).toBe(true);
    expect(out.taxonomyContext.length).toBeLessThan(stage.taxonomyContext.length + 40);
  });
  it('leaves the input alone when the turn captured no renderer', () => {
    cfg.network.cite_shortlist_enabled = 1;
    const bare = { taxonomyContext: 'X' } as unknown as StagePromptInput;
    expect(citeStageInputWithShortlist(bare, d)).toBe(bare);
  });
});
