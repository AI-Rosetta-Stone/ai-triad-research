// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Characterization pins for extractCalibrationData (t/3654), written against the original before its complexity refactor.
 *
 * Two debates are pinned whole: one with every input the extractor reads, and an empty one. Every other case changes
 * one thing in the full debate and pins only the fields that changed. A wanted change to a metric: re-run with `-u` and
 * read the diff.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { DebateSession } from '../types.js';
import type { ConflictFile } from '../taxonomyLoader.js';
import { PROMPT_VERSION } from '../prompts.js';
import { getGlobalRecorder, setGlobalRecorder, FlightRecorder } from '../../flight-recorder/index.js';
import { extractCalibrationData } from './extract.js';

type Json = Record<string, any>;
type Config = NonNullable<Parameters<typeof extractCalibrationData>[2]>;

const drift = (speaker: string, score: number, statuses: string[]): Json => ({
  speaker, round: 2, sycophancy_score: score, claims: statuses.map((status, i) => ({ id: `${speaker}-${i}`, status })),
});

/** A debate that gives every block of the extractor something to count. */
function fullSession(): Json {
  return {
    id: 'debate-1', title: 'T', phase: 'closed', source_type: 'topic', source_ref: '', source_content: '', user_is_pover: false,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', context_summaries: [],
    active_povers: ['accelerationist', 'safetyist', 'skeptic'],
    debate_model: 'model-a', config: { model: 'model-b' }, model: 'model-c',
    evaluator_model_id: 'judge-1', initial_speaker_models: { safetyist: 'm1' }, speaker_model_failovers: [{ speaker: 'safetyist' }],
    model_pool: ['m1', 'm2'], model_api_id: 'api-1', failover_tracking: { count: 1 },
    topic: {
      original: 'AI policy', refined: null, final: 'AI policy',
      critique: {
        composite_score: 11, reframe_applied: true, lineage_frame: 'precaution',
        structural_score: { crux_density: 0, evidence_coverage: 1, bdi_heterogeneity: 0, abstraction_level: 2, situation_activation: 0 },
        frame_score: { conditionality: 0, mechanism: 1, stakeholder: 0, tension: 1, scope: 0 },
      },
      scope: {
        core_proposition: 'Licence frontier models', constraint_confidence: 0.8, relevant_disciplines: ['law', 'economics'],
        key_tensions: [], off_scope_topics: ['sport'], drift_signatures: ['a', 'b', 'c'], example_ceiling: null,
      },
    },
    neutral_evaluations: [
      { checkpoint: 'midpoint', overall_assessment: { debate_is_engaging_real_disagreement: false }, cruxes: [] },
      {
        checkpoint: 'final', overall_assessment: { debate_is_engaging_real_disagreement: true },
        cruxes: ['addressed', 'partially_addressed', 'unaddressed', 'addressed', 'other', 'other'].map((status, i) => ({ id: `nc-${i}`, status, description: `crux ${i}`, speakers_involved: ['A'], ...(i < 2 ? { embedding: [1 - i, i] } : {}) })),
      },
    ],
    neutral_speaker_mapping: { reverse: { 'Speaker A': 'accelerationist' } },
    transcript: [
      {
        id: 'S1', type: 'opening', speaker: 'accelerationist', content: 'We should build fast. Growth brings hope and progress for everyone.',
        taxonomy_refs: [{ node_id: 'acc-beliefs-001' }, { node_id: 'sit-001' }, { node_id: 'saf-beliefs-002' }],
        metadata: {
          round: 1, moderator_trace: { drift_detected: true },
          injection_manifest: {
            povNodeIds: ['acc-beliefs-001', 'acc-beliefs-002', 'saf-beliefs-002', 'acc-desires-003'], povPrimaryIds: ['acc-beliefs-001', 'acc-beliefs-002', 'acc-beliefs-009'], situationNodeIds: ['sit-001', 'sit-002'], node_scores: [0.9, 0.4],
            lineage_boost: { boostedNodeIds: ['acc-beliefs-001', 'acc-beliefs-002'], promotedNodeIds: ['acc-beliefs-001', 'acc-beliefs-002', 'acc-beliefs-005'] },
            scope_filter_trace: { demoted: [{ nodeId: 'acc-beliefs-001' }, { nodeId: 'acc-beliefs-007' }, { nodeId: 'acc-beliefs-008' }] },
          },
        },
      },
      {
        id: 'S2', type: 'statement', speaker: 'safetyist', content: 'We fear a disaster. The danger is urgent, the risk is unacceptable and we must act immediately. An independent body with the power to stop the clock protects every camp from rushed deployment.',
        taxonomy_refs: [{ node_id: 'saf-beliefs-002' }, { node_id: 'sit-002' }],
        metadata: { round: 2, recycling_detected: true, no_new_refs: true, moderator_trace: { drift_detected: false }, injection_manifest: { povNodeIds: ['saf-beliefs-002', 'saf-beliefs-003', 'saf-beliefs-004'], node_scores: [0.7] } },
      },
      { id: 'M1', type: 'system', speaker: 'system', content: '[Sycophancy guard] fired', metadata: { moderator_trace: { drift_detected: false }, injection_manifest: { povNodeIds: ['skp-beliefs-009'], lineage_boost: { boostedNodeIds: ['skp-beliefs-009'] } } } },
      { id: 'S3', type: 'statement', speaker: 'accelerationist', content: 'Markets correct unsafe products faster than rules do.', taxonomy_refs: [{ node_id: 'saf-beliefs-004' }], metadata: { round: 3, recycling_detected: true, no_new_refs: false } },
      { id: 'S4', type: 'statement', speaker: 'skeptic', content: 'Every camp is protected from rushed deployment by an independent body that can stop the clock. That is a hopeful, promising opportunity.', metadata: { round: 4 } },
      { id: 'S5', type: 'statement', speaker: 'skeptic', content: 'Nothing here is new.' },
      { id: 'C1', type: 'concluding', speaker: 'system', content: 'Synthesis.', metadata: { synthesis: { preferences: [{ prevails: 'K1', claim_ids: ['K1', 'K2'] }], argument_map: [{ claim_id: 'K1', claim: 'Growth brings progress' }, { claim_id: 'K2', claim: 'Disaster is a danger' }] } } },
    ],
    argument_network: {
      nodes: [
        { id: 'AN-1', speaker: 'accelerationist', text: 'Growth brings progress', source_entry_id: 'S1', computed_strength: 0.8, extraction_confidence: 0.9, embedding: [1, 0], evidence_graph: { evidence_items: [{ source_doc_id: 'doc-1' }, { source_doc_id: 'doc-2' }] } },
        { id: 'AN-2', speaker: 'safetyist', text: 'Disaster is a danger', source_entry_id: 'S2', computed_strength: 0.6, extraction_confidence: 0.5, embedding: [0.6, 0.8] },
        { id: 'AN-3', speaker: 'accelerationist', text: 'Markets correct products', source_entry_id: 'S3', computed_strength: 0.2, extraction_confidence: 0.6, embedding: [0, 1] },
        { id: 'AN-4', speaker: 'skeptic', text: 'Evidence is thin', source_entry_id: 'S4', computed_strength: 0.4 },
        { id: 'AN-5', speaker: 'document', text: 'A source says so', source_entry_id: 'S1', extraction_confidence: null },
        { id: 'AN-6', speaker: 'system', text: 'A system note', source_entry_id: 'M1', extraction_confidence: 0.777 },
      ],
      edges: [
        { id: 'E1', source: 'AN-2', target: 'AN-1', type: 'attacks', attack_type: 'rebut', scheme: 'REFRAME', weight: 0.7 },
        { id: 'E2', source: 'AN-3', target: 'AN-1', type: 'supports', weight: 0.5 },
        { id: 'E3', source: 'AN-4', target: 'AN-2', type: 'attacks', attack_type: 'undercut', weight: 0.3 },
      ],
    },
    argument_network_diagnostics: { rejectionReasons: { low_marginal_value: 4 } },
    crux_tracker: [
      { id: 'AN-1', state: 'undecided', description: 'd1', speakers_involved: ['accelerationist'], attacking_claim_ids: ['AN-2'], counterfactual_type: 'interventional' },
      { id: 'AN-2', state: 'resolved', description: 'd2', speakers_involved: ['safetyist'], attacking_claim_ids: [], counterfactual_type: 'backtracking' },
      { id: 'AN-3', state: 'open', description: 'd3', speakers_involved: [], attacking_claim_ids: [], counterfactual_type: 'normative' },
      { id: 'AN-9', state: 'undecided', description: 'd4', speakers_involved: [], attacking_claim_ids: [], counterfactual_type: 'none' },
      { id: 'AN-8', state: 'undecided', description: 'd5', speakers_involved: [], attacking_claim_ids: [] },
    ],
    unanswered_claims_ledger: [{ id: 'u1', addressed_round: 2 }, { id: 'u2' }, { id: 'u3', addressed_round: 0 }],
    adaptive_staging_diagnostics: {
      confidence_deferrals: 3, gc_events: [{}, {}],
      signal_telemetry: [
        { round: 1, phase: 'thesis', composite: { argumentative_saturation_score: 0.1, convergence_score: 0.2 }, signals: { a: 1 }, confidence: { global: 0.5, extraction: 0.4, stability: 0.6 }, predicate_result: { components: { effective_floor: 0.39 } } },
        { round: 2, phase: 'thesis', confidence: { extraction: 0.9, stability: 0.3 }, predicate_result: { components: { effective_floor: 0.1 } } },
        { round: 3, phase: 'thesis', confidence: { global: 0.5, extraction: 0.2 }, predicate_result: { components: { effective_floor: 0.4 } } },
        { round: 4, phase: 'synthesis', composite: { argumentative_saturation_score: 0.7, convergence_score: 0.6 }, signals: { a: 2, b: 3 }, confidence: { global: 0.5, extraction: 0.5, stability: 0.5 } },
      ],
      phases: [{ phase: 'synthesis', rounds: [4], exit_reason: 'Converged', force_active: false }],
    },
    convergence_signals: [
      { entry_id: 'S1', round: 1, speaker: 'accelerationist', concession_opportunity: { concession_used: true, outcome: 'taken' } },
      { entry_id: 'S2', round: 2, speaker: 'accelerationist', concession_opportunity: { concession_used: true, outcome: 'taken' } },
      { entry_id: 'S3', round: 3, speaker: 'skeptic', concession_opportunity: { concession_used: false, outcome: 'none' } },
      { entry_id: 'S4', round: 4, speaker: 'safetyist', concession_opportunity: { concession_used: true, outcome: 'taken' } },
      { entry_id: 'S5', round: 5, speaker: 'skeptic', concession_opportunity: { concession_used: false, outcome: 'missed' } },
      { entry_id: 'S5', round: 6, speaker: 'skeptic', concession_opportunity: { concession_used: false, outcome: 'none' } },
      { entry_id: 'S5', round: 7, speaker: 'accelerationist', concession_opportunity: { concession_used: true, outcome: 'taken' } },
    ],
    turn_validations: { S2: { final: { issues: ['schema missing', 'same moves again'] } }, S3: { final: { issues: ['unknown move'] } } },
    diagnostics: {
      overview: { total_ai_calls: 42 },
      entries: {
        S1: {
          stage_diagnostics: [
            { stage: 'brief', prompt: 'x'.repeat(100), work_product: {}, prompt_component_chars: { taxonomy_chars: 10, transcript_chars: 90, hints_chars: 30, edge_chars: 1, commitment_chars: 9, an_summary_chars: 5 } },
            { stage: 'cite', prompt: 'x'.repeat(51), work_product: { grounding_confidence: 0.9 }, prompt_component_chars: { taxonomy_chars: 20, transcript_chars: 80, hints_chars: 31, edge_chars: 0, commitment_chars: 10, an_summary_chars: 4 } },
            { stage: 'draft', work_product: { grounding_confidence: 0.1 } },
          ],
          extraction_trace: { prompt_chars: 400 }, topic_alignment: { topic_aligned: true, repaired: false },
          extraction_coverage: { coverage_rate: 0.75 }, entailment_repairs: [{ verdict: 'entailed' }, { verdict: 'neutral', repaired_text: 'fixed' }],
        },
        S2: {
          stage_diagnostics: [{ stage: 'cite', work_product: { grounding_confidence: 0.6 } }, { stage: 'cite', work_product: { grounding_confidence: 'high' } }, { stage: 'cite' }],
          topic_alignment: { topic_aligned: true, repaired: true }, extraction_coverage: { coverage_rate: 0.5 }, entailment_repairs: [{ verdict: 'entailed', repaired_text: null }],
        },
        S3: { extraction_trace: {}, topic_alignment: { topic_aligned: false, repaired: false }, extraction_coverage: { coverage_rate: 0.1 } },
        S4: {},
      },
    },
    situation_score_map: {
      'sit-001': { relevance: 0.9, diversity: 0.8, freshness: 0.7, bdi_entropy: 0.6, conflict_openness: 0.5 },
      'sit-003': { relevance: 0.1, diversity: 0.2, freshness: 0.3, bdi_entropy: 0.4, conflict_openness: 0.5 },
    },
    per_claim_drift: [drift('safetyist', 0.9, ['abandoned', 'abandoned']), drift('safetyist', 0.3, ['held', 'abandoned', 'held']), drift('skeptic', 0.4, ['held'])],
    qbaf_runs_total: 8, qbaf_runs_oscillated: 2, last_qbaf_result: { iterations: 17 }, max_qbaf_damping_level: 3,
    process_rewards: [
      { round: 1, speaker: 'safetyist', score: 0.5, components: { a: 1 }, extra: 'dropped' },
      { round: 2, speaker: 'skeptic', score: 0.2, components: { a: 2 } },
      { round: 3, speaker: 'skeptic', score: 0.9, components: { a: 3 } },
    ],
    doc_meta: { 'doc-1': { title: 'Journal of AI 2024' } },
    drift_telemetry: [{ round: 1, value: 0.1 }],
    frame_embeddings: { accelerationist: { model: 'm', dim: 2, frames: [{ frame: 'progress', embedding: [1, 0] }, { frame: 'speed', embedding: [0.9, 0.1] }] }, skeptic: { model: 'm', dim: 2, frames: [{ frame: 'proof', embedding: [0.1, 0.9] }] } },
    frame_similarity_series: { skeptic: [{ frame: 'proof', sims: { S2: 0.9, S3: 0.1, S4: 0.9, S5: 0.1 } }] },
  };
}

function emptySession(): Json {
  return { id: 'debate-0', topic: { original: 'x', refined: null, final: 'x' }, transcript: [] };
}

const interventions = [
  { speaker: 'accelerationist', round: 2, injected_node_id: 'saf-beliefs-004', target_camp: 'safetyist' },
  { speaker: 'accelerationist', round: 3, injected_node_id: 'saf-beliefs-004', target_camp: 'safetyist' },
  { speaker: 'accelerationist', round: 0, injected_node_id: 'saf-beliefs-002', target_camp: 'safetyist' },
  { speaker: 'skeptic', round: -1, injected_node_id: 'none', target_camp: 'safetyist' },
];

const exploration = {
  source_debate_id: 'src-1', source_model: 'src-model', cruxes: [1, 2], effective_situations: [1], ineffective_situations: [1, 2, 3], argument_sketch: { nodes: [1, 2, 3, 4] },
  recommended_config: { situation_cap: 5 },
} as unknown as Config['explorationSummary'];

const everySetting: Config = {
  argumentationExitThreshold: 0.11, relevanceThreshold: 0.12, draftTemperature: 0.13, attackWeights: [1, 2, 3], argumentativeSaturationWeights: { a: 1 }, recentWindow: 14, gcTrigger: 15,
  polarityResolvedThreshold: 0.16, maxNodesCap: 17, semanticRecyclingThreshold: 0.18, clusterMinSimilarity: 0.19, duplicateSimilarityThreshold: 0.2, fireConfidenceThreshold: 0.21, cohesionClearTheme: 0.22,
  kpDivisor: 23, budgetHardMultiplier: 24, situationMaxNodes: 25,
};

const zeroSettings: Config = {
  argumentationExitThreshold: 0, relevanceThreshold: 0, draftTemperature: 0, recentWindow: 0, gcTrigger: 0, polarityResolvedThreshold: 0, maxNodesCap: 0, semanticRecyclingThreshold: 0,
  clusterMinSimilarity: 0, duplicateSimilarityThreshold: 0, fireConfidenceThreshold: 0, cohesionClearTheme: 0, kpDivisor: 0, budgetHardMultiplier: 0, situationMaxNodes: 0,
};

/** The output as text: keys in the order they were made, and a key set to undefined shown as such. */
const show = (value: unknown): string => JSON.stringify(value, (_k, v) => (v === undefined ? '(undefined)' : typeof v === 'number' && !Number.isFinite(v) ? `(${v})` : v)) ?? '(undefined)';

function run(session: Json, config?: Config): Record<string, string> {
  const before = structuredClone(session);
  const point = config ? extractCalibrationData(session as unknown as DebateSession, 'local', config) : extractCalibrationData(session as unknown as DebateSession, 'local');
  expect(session).toEqual(before);
  return Object.fromEntries(Object.entries(point).map(([k, v]) => [k, k === 'prompt_version' && v === PROMPT_VERSION ? '(PROMPT_VERSION)' : show(v)]));
}

const lines = (fields: Record<string, string>): string => Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n');

/** Only what differs from the full debate's own output. */
function changes(fields: Record<string, string>): string {
  const base = run(fullSession());
  const out = Object.entries(fields).filter(([k, v]) => base[k] !== v).map(([k, v]) => `${k}: ${v}`);
  out.push(...Object.keys(base).filter(k => !(k in fields)).map(k => `${k}: (no field)`));
  return out.join('\n');
}

/** One change to the full debate; the name says what. A case that changes nothing in the output pins that too. */
const cases: Record<string, (s: Json) => Config | void> = {
  'evaluation: marked invalid': s => { s.neutral_evaluations[1].evaluation_invalid = true; },
  'evaluation: no final one': s => { s.neutral_evaluations.pop(); },
  'evaluation: no cruxes': s => { s.neutral_evaluations[1].cruxes = []; },
  'evaluation: not engaging': s => { s.neutral_evaluations[1].overall_assessment.debate_is_engaging_real_disagreement = false; },
  'model: from config': s => { delete s.debate_model; },
  'model: from the session': s => { delete s.debate_model; delete s.config; },
  'model: unknown': s => { delete s.debate_model; delete s.config; delete s.model; },
  'staging: none': s => { delete s.adaptive_staging_diagnostics; },
  'staging: no telemetry, one gc number': s => { s.adaptive_staging_diagnostics.signal_telemetry = []; s.adaptive_staging_diagnostics.gc_events = 7; },
  'staging: last entry has no scores': s => { s.adaptive_staging_diagnostics.signal_telemetry.push({ round: 5, phase: 'x' }); s.adaptive_staging_diagnostics.gc_events = 'odd'; },
  'staging: stability is the bottleneck': s => { s.adaptive_staging_diagnostics.signal_telemetry = [{ confidence: { extraction: 0.9, stability: 0.3 } }, { confidence: { stability: 0.2 } }, { confidence: { extraction: 0.1 } }]; },
  'staging: equal counts give extraction': s => { s.adaptive_staging_diagnostics.signal_telemetry = [{ confidence: { extraction: 0.9, stability: 0.3 } }, { confidence: { extraction: 0.1 } }]; },
  'staging: low floors counted only with a global confidence': s => { s.adaptive_staging_diagnostics.signal_telemetry = [0.1, 0.2, 0.4, undefined].map(f => ({ confidence: { global: 0 }, predicate_result: { components: { effective_floor: f } } })); },
  'staging: iteration cap': s => { s.adaptive_staging_diagnostics.phases[0] = { phase: 'x', exit_reason: 'max total rounds', force_active: true }; },
  'staging: other cap': s => { s.adaptive_staging_diagnostics.phases.push({ phase: 'x', exit_reason: 'Hit Max something', force_active: true }); },
  'staging: legacy phases': s => { delete s.adaptive_staging_diagnostics.phases[0].force_active; },
  'fixed rounds: finished': s => { delete s.adaptive_staging_diagnostics; s.fixed_rounds_diagnostics = { rounds_configured: 3, rounds_completed: 3 }; },
  'fixed rounds: cut short': s => { delete s.adaptive_staging_diagnostics; s.fixed_rounds_diagnostics = { rounds_configured: 3, rounds_completed: 2 }; },
  'fixed rounds: none configured': s => { delete s.adaptive_staging_diagnostics; s.fixed_rounds_diagnostics = { rounds_configured: 0, rounds_completed: 0 }; },
  'fixed rounds: no record and no conclusion': s => { delete s.adaptive_staging_diagnostics; s.transcript.pop(); },
  'first round exit': s => { delete s.adaptive_staging_diagnostics; s.transcript.splice(2, 4); },
  'api ceiling hit': s => { s.transcript[2].content = 'API hard ceiling hit at 100'; },
  'transcript: an entry without text': s => { delete s.transcript[4].content; },
  'network: none': s => { delete s.argument_network; },
  'network: no nodes': s => { s.argument_network = { nodes: [], edges: [] }; },
  'network: only a document and the system': s => { s.argument_network.nodes = s.argument_network.nodes.slice(4); s.argument_network.edges = []; },
  'network: no confidence on any node': s => { for (const n of s.argument_network.nodes) delete n.extraction_confidence; },
  'network: evidence on a second claim': s => { s.argument_network.nodes[1].evidence_graph = { evidence_items: [{ source_doc_id: 'doc-1' }] }; },
  'network: document titles from the caller': s => { s.argument_network.nodes[0].evidence_graph = { evidence_items: [{ source_doc_id: 'doc-1' }] }; return { docMeta: { 'doc-1': { title: 'A blog 1999' } } as unknown as Config['docMeta'] }; },
  'ledger: none': s => { delete s.unanswered_claims_ledger; },
  'cruxes: none tracked': s => { delete s.crux_tracker; },
  'cruxes: empty tracker': s => { s.crux_tracker = []; },
  'cruxes: tracker is not a list': s => { s.crux_tracker = { cruxes: [] }; s.argument_network.nodes = []; },
  'scores: only two': s => { delete s.transcript[1].metadata.injection_manifest.node_scores; },
  'scores: exactly three, equal': s => { s.transcript[0].metadata.injection_manifest.node_scores = [0.7, 0.7]; },
  'recycling: no statements': s => { s.transcript = [s.transcript[0]]; },
  'density: from a document': s => { s.document_analysis = { word_count: 1500 }; },
  'density: document of no words': s => { s.document_analysis = { word_count: 0 }; },
  'density: nobody spoke': s => { s.transcript = s.transcript.filter((e: Json) => e.type === 'system'); },
  'rejections: none': s => { delete s.argument_network_diagnostics; },
  'concessions: two apart, then three apart': s => { s.convergence_signals = [['a', true], ['b', false], ['c', true], ['b', false], ['b', false], ['a', true], ['b', true]].map(([speaker, used]) => ({ speaker, concession_opportunity: { concession_used: used } })); },
  'concessions: one speaker twice': s => { s.convergence_signals = ['a', 'a'].map(speaker => ({ speaker, concession_opportunity: { concession_used: true } })); },
  'concessions: a signal without the field': s => { for (const c of s.convergence_signals) if (!c.concession_opportunity.concession_used) delete c.concession_opportunity; },
  'concessions: no signals': s => { delete s.convergence_signals; },
  'diagnostics: none': s => { delete s.diagnostics; },
  'diagnostics: entries without content': s => { s.diagnostics.entries = { S1: {}, S2: { stage_diagnostics: [{ stage: 'cite', work_product: {} }], extraction_trace: { prompt_chars: 0 }, entailment_repairs: [] } }; },
  'diagnostics: one component set': s => { s.diagnostics.entries.S1.stage_diagnostics.splice(1, 1); },
  'diagnostics: nothing repaired or entailed': s => { for (const e of Object.values(s.diagnostics.entries) as Json[]) if (e.entailment_repairs) e.entailment_repairs = [{ verdict: 'contradicted' }]; },
  'prompts: odd sizes round the mean': s => { s.diagnostics.entries = { S1: { stage_diagnostics: [{ prompt: 'ab' }, { prompt: 'abc' }, { prompt: '' }] } }; },
  'situations: no scores': s => { delete s.situation_score_map; },
  'situations: empty scores': s => { s.situation_score_map = {}; },
  'situations: none injected': s => { delete s.transcript[0].metadata.injection_manifest.situationNodeIds; },
  'situations: the referenced one also scored': s => { s.situation_score_map['acc-beliefs-001'] = s.situation_score_map['sit-003']; s.situation_score_map['sit-002'] = s.situation_score_map['sit-003']; },
  'topic: no critique': s => { delete s.topic.critique; },
  'topic: strong, no frame score': s => { delete s.topic.critique.frame_score; s.topic.critique.structural_score = { crux_density: 1, evidence_coverage: 0, bdi_heterogeneity: 1, abstraction_level: 0, situation_activation: 1 }; s.topic.critique.reframe_applied = false; delete s.topic.critique.lineage_frame; },
  'topic: the other frame scores are zero': s => { s.topic.critique.frame_score = { conditionality: 1, mechanism: 0, stakeholder: 1, tension: 0, scope: 1 }; },
  'topic: no scope': s => { delete s.topic.scope; },
  'topic: full scope': s => { s.topic.scope.key_tensions = ['t']; s.topic.scope.example_ceiling = 'e'; },
  'topic: blank scope': s => { s.topic.scope = { core_proposition: '', constraint_confidence: 0, relevant_disciplines: [], off_scope_topics: [], drift_signatures: [], example_ceiling: 0 }; },
  'lineage: nothing boosted': s => { delete s.transcript[0].metadata.injection_manifest.lineage_boost; },
  'lineage: boosted, none promoted, none injected': s => { const m = s.transcript[0].metadata.injection_manifest; delete m.lineage_boost.promotedNodeIds; delete m.povNodeIds; delete s.transcript[1].metadata.injection_manifest; },
  'lineage: promoted only': s => { delete s.transcript[0].metadata.injection_manifest.lineage_boost.boostedNodeIds; },
  'sycophancy: words from a speaker, not the system': s => { s.transcript[2].type = 'statement'; },
  'sycophancy: no guard': s => { s.transcript[2].content = 'A note'; },
  'drift: none': s => { delete s.per_claim_drift; delete s.drift_telemetry; },
  'drift: no claims': s => { s.per_claim_drift = [drift('skeptic', 0.4, [])]; s.drift_telemetry = []; },
  'solver: no runs': s => { delete s.qbaf_runs_total; delete s.qbaf_runs_oscillated; delete s.last_qbaf_result; delete s.max_qbaf_damping_level; },
  'solver: runs, none oscillated': s => { delete s.qbaf_runs_oscillated; },
  'rewards: none': s => { delete s.process_rewards; },
  'rewards: empty': s => { s.process_rewards = []; },
  'alignment: nobody measured': s => { for (const e of Object.values(s.diagnostics.entries) as Json[]) delete e.topic_alignment; },
  'scope filter: nothing demoted': s => { delete s.transcript[0].metadata.injection_manifest.scope_filter_trace; },
  'scope filter: demoted twice, referenced once': s => { s.transcript[1].metadata.injection_manifest.scope_filter_trace = { demoted: [{ nodeId: 'acc-beliefs-001' }, { nodeId: 'saf-beliefs-002' }] }; },
  'moderator: no traces': s => { for (const e of s.transcript) if (e.metadata) delete e.metadata.moderator_trace; },
  'insularity: interventions': () => ({ insularityInterventions: interventions }),
  'insularity: an empty list of interventions': () => ({ insularityInterventions: [] }),
  'another topic, none held': s => { s.topic_id = 'housing'; s.active_povers = ['tenant', 'landlord', 'user']; },
  'another topic, camps of the session\'s own': s => { s.topic_id = 'housing'; delete s.active_povers; return { camps: { id: 'housing', campKeys: ['tenant'], camps: [] } as unknown as Config['camps'] }; },
  'frames: none declared': s => { delete s.frame_embeddings; delete s.frame_similarity_series; },
  'optional records: none': s => { for (const k of ['evaluator_model_id', 'initial_speaker_models', 'speaker_model_failovers', 'model_pool', 'model_api_id', 'failover_tracking', 'turn_validations', 'doc_meta']) delete s[k]; },
  'exploration summary': () => ({ explorationSummary: exploration, situationMaxNodes: 3 }),
  'exploration summary without advice': () => ({ explorationSummary: { ...(exploration as object), recommended_config: undefined } as unknown as Config['explorationSummary'], situationMaxNodes: 3 }),
  'every setting': () => everySetting,
  'settings of zero are kept': () => zeroSettings,
  'conflicts given': () => ({ conflicts: [] as ConflictFile[] }),
  'conflicts given, no nodes': s => { s.argument_network.nodes = []; return { conflicts: [] as ConflictFile[] }; },
};

describe('extractCalibrationData characterization (t/3654)', () => {
  const recorder = getGlobalRecorder();
  let warned: string[];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
    warned = [];
    const stand = new FlightRecorder({ capacity: 50 });
    vi.spyOn(stand, 'record').mockImplementation(((e: Json) => { warned.push(show(e)); }) as never);
    setGlobalRecorder(stand);
  });
  afterEach(() => {
    vi.useRealTimers();
    setGlobalRecorder(recorder as never);
  });

  it('a debate with everything', () => { expect(lines(run(fullSession()))).toMatchSnapshot(); expect(warned).toEqual([]); });
  it('an empty debate', () => { expect(lines(run(emptySession()))).toMatchSnapshot(); expect(warned).toEqual([]); });

  it.each(Object.keys(cases))('%s', name => {
    const session = fullSession();
    const config = cases[name](session);
    const text = changes(run(session, config ?? undefined));
    expect([text || '(nothing changes)', ...warned].join('\n')).toMatchSnapshot();
  });
});
