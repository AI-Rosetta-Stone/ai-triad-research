// @vitest-environment node
// t/1832 (TL p/16#968, DebateDiagnostics t/1835): the PINNED public shape of a community debate's additions. A fully populated raw
// debate goes through the real projector with a published-id set; the output must equal fixtures/communityDebatePublicExample.json
// byte for byte, so any key added or dropped fails here. DebateDiagnostics builds its hosted Debate/Evidence sections against that
// file. To change it on purpose: run with UPDATE_PUBLIC_SHAPE=1, then Security reviews the diff of the fixture.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { projectDebatePublicAdditions, PUBLIC_ADDITION_KEYS } from '../community/debatePublicAdditions.js';
import { narrowTranscriptMetadata } from '../community/argumentNetworkProjection.js';

const FIXTURE = path.join(__dirname, 'fixtures', 'communityDebatePublicExample.json');
const PUBLISHED = new Set(['acc-beliefs-001', 'saf-desires-002', 'skp-intentions-004', 'sit-003']);
const UNPUBLISHED = 'acc-beliefs-999';
const PROMPT = 'You are a moderator. SYSTEM PROMPT: choose the next speaker';

function raw(): Record<string, unknown> {
  return {
    argument_network: { nodes: [{ id: 'n1' }, { id: 'n2' }], edges: [] },
    commitments: { safetyist: { asserted: ['A1'], conceded: ['C1'], challenged: ['H1'] } },
    convergence_signals: [{
      entry_id: 'e1', round: 1, speaker: 'safetyist',
      move_polarity: { confrontational: 1, collaborative: 2, ratio: 0.5 }, dialectical_engagement: { targeted: 2, standalone: 1, ratio: 0.67 },
      argument_redundancy: { avg_self_overlap: 0.1, max_self_overlap: 0.3 }, dominant_counterargument: { node_id: 'n1', strength: 0.7, attacker: 'skeptic', bdi_category: 'Beliefs', moderator_trace: PROMPT },
      concession_opportunity: { strong_attacks_faced: 1, concession_used: false, outcome: 'missed' }, position_drift: { overlap_with_opening: 0.9, drift: 0.1 },
      crux_engagement_rate: { used_this_turn: true, cumulative_count: 2, cumulative_follow_through: 1 }, prompt: PROMPT,
    }],
    extraction_summary: { total_turns: 2, total_proposed: 5, total_accepted: 3, total_rejected: 2, acceptance_rate: 0.6, an_growth_series: [{ round: 1, cumulative_count: 2 }], plateau_detected: false, rejection_reason_totals: { truncated: 2 }, unattributed_claim_ratio: 0.1, model: 'gemini-x' },
    exclude_greatest_hits: true,
    taxonomy_gap_analysis: { pov_coverage: { safetyist: { never_injected: [UNPUBLISHED] } }, bdi_balance: { safetyist: { beliefs: { node_count: 5, cited_count: 2, argument_count: 9 }, desires: { node_count: 1, cited_count: 0 }, intentions: { node_count: 2, cited_count: 1 }, weakest_category: 'desires', recommendation: PROMPT } } },
    gap_injections: [{ round: 1, arguments: [{ argument: PROMPT, relevant_povs: ['acc'] }] }, { round: 2 }],
    cross_cutting_proposals: [{ id: 'p1', text: PROMPT, node: UNPUBLISHED }],
    diagnostics: { entries: { e1: { stage_diagnostics: { prompt: PROMPT }, extracted_claims: [PROMPT], extraction_trace: {
      entry_id: 'e1', round: 1, speaker: 'safetyist', status: 'ok', attempt_count: 1, prompt_chars: 900, prompt_token_estimate: 300, response_chars: 400, response_truncated: false, model: 'gemini-x', response_time_ms: 812,
      candidates_proposed: 3, candidates_accepted: 2, candidates_rejected: 1, rejection_reasons: { truncated: 1 }, rejected_overlap_pcts: [0.9], max_overlap_vs_existing: 0.9,
      an_node_count_before: 1, an_node_count_after: 3, an_nodes_added_ids: ['n1', 'zz-not-served'], prompt_hash: 'abcdef', extraction_prompt_version: 'v9',
      attribution_attributed: 2, attribution_unattributed: 1, attribution_missing_embedding: 0, attribution_novel_argument: 0,
      attribution_decisions: [{ claim_id: 'c1', primary_ref: 'acc-beliefs-001', attribution_confidence: 0.8, secondary_refs_count: 1 }, { claim_id: 'c2', primary_ref: UNPUBLISHED, attribution_confidence: 0.4, secondary_refs_count: 0 }],
    } } } },
  };
}

const manifestMeta = (): Record<string, unknown> => ({
  round: 1, moderator_trace: { selection_prompt: PROMPT, selection_response: PROMPT }, probing_questions: ['q?'],
  injection_manifest: {
    povNodeIds: ['acc-beliefs-001', UNPUBLISHED], povPrimaryIds: ['saf-desires-002'], situationNodeIds: ['sit-003'],
    lineage_boost: { boosted: 1, promoted: 0, boostedNodeIds: ['skp-intentions-004'], promotedNodeIds: [] },
    testing_selection: { selected_tiers: { untested: 1, cited: 0, contested: 0, well_tested: 2 }, well_tested_excluded: 1, well_tested_reeligible: 0, greatest_hits_excluded: 0, under_tested_boosted: 0, under_tested_promoted: 0, well_tested_excluded_ids: [UNPUBLISHED], well_tested_reeligible_ids: [], greatest_hits_excluded_ids: [], under_tested_promoted_ids: [] },
    vulnerabilityCount: 2, policyCount: 1, nodeScores: { a: 1 }, scoring_mode: 'x', scope_filter_trace: [PROMPT], totalTokenEstimate: 1234,
  },
});

function publicShape(): Record<string, unknown> {
  const { additions } = projectDebatePublicAdditions(raw(), PUBLISHED);
  return { ...additions, transcript_metadata_example: narrowTranscriptMetadata(manifestMeta(), PUBLISHED) };
}

describe('the pinned public shape of a community debate\'s additions (t/1832)', () => {
  it('equals fixtures/communityDebatePublicExample.json exactly (UPDATE_PUBLIC_SHAPE=1 rewrites it, then Security reviews the diff)', () => {
    const got = JSON.stringify(publicShape(), null, 2) + '\n';
    if (process.env.UPDATE_PUBLIC_SHAPE === '1') fs.writeFileSync(FIXTURE, got);
    expect(got).toBe(fs.readFileSync(FIXTURE, 'utf8'));
  });
  it('the top-level keys are exactly PUBLIC_ADDITION_KEYS plus the transcript metadata example', () => {
    expect(Object.keys(publicShape())).toEqual([...PUBLIC_ADDITION_KEYS, 'transcript_metadata_example']);
  });
  it('nothing private reaches the fixture: no prompt text, model id, hash, version, trace internals or unpublished id', () => {
    const text = JSON.stringify(publicShape());
    for (const bad of [PROMPT, 'SYSTEM PROMPT', 'gemini-x', 'abcdef', 'v9', 'moderator_trace', 'selection_prompt', 'stage_diagnostics', 'prompt_hash', 'prompt_chars', 'response_time_ms', 'nodeScores', 'scope_filter_trace', 'totalTokenEstimate', 'weakest_category', 'recommendation', 'pov_coverage', 'zz-not-served', UNPUBLISHED]) {
      expect(text, bad).not.toContain(bad);
    }
  });
});
