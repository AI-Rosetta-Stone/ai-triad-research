// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Characterization pins for runModeratorSelection (t/3656), written against the original before its complexity refactor.
 *
 * The modules it calls are stand-ins with scripted answers. Each case pins every call in order with its arguments,
 * every AI request, entry, progress line, warning and log record, and the result. The first case is pinned whole; the
 * others change one thing and pin only what differs. A wanted change: re-run with `-u` and read the diff.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Json = Record<string, any>;

const h = await vi.hoisted(async () => import('./__tests__/callPins.js'));

vi.mock('./moderator.js', async importOriginal => ({
  ...await importOriginal<object>(),
  ...h.stands('initModeratorState', 'validateRecommendation', 'updateModeratorState', 'computeDebateHealthScore', 'updateSliBreaches', 'computeTriggerEvaluationContext', 'formatTriggerContext', 'buildIntervention', 'buildInterventionBriefInjection', 'getConcludingResponder', 'shouldFirePolicyChallenge', 'detectCruxFocusTrigger', 'buildCruxFocusInterventionText'),
}));
vi.mock('./prompts.js', async importOriginal => ({ ...await importOriginal<object>(), ...h.stands('moderatorSelectionPrompt', 'moderatorInterventionPrompt', 'selectReframingMetaphor') }));
vi.mock('./argumentNetwork.js', async importOriginal => ({ ...await importOriginal<object>(), ...h.stands('formatArgumentNetworkContext', 'formatUnansweredClaimsHint', 'formatSpecifyHint') }));
vi.mock('./helpers.js', async importOriginal => ({ ...await importOriginal<object>(), ...h.stands('formatRecentTranscript') }));
vi.mock('./moderatorEngineTriggers.js', async importOriginal => ({ ...await importOriginal<object>(), ...h.stands('applyEngineFloor', 'checkModeratorDormancy', 'recordEnginePin') }));
vi.mock('./revoiceGate.js', async importOriginal => ({ ...await importOriginal<object>(), ...h.stands('runPropositionalGate') }));
vi.mock('./commitOpenings.js', async importOriginal => ({ ...await importOriginal<object>(), ...h.stands('priorCommitTexts', 'latestTurnOf', 'warnOnCommitRepeat') }));
vi.mock('../ai-client/registry.js', async importOriginal => ({ ...await importOriginal<object>(), inferBackend: (id: string) => (id.startsWith('slow') ? 'deepseek' : 'gemini') }));
vi.mock('./phaseTransitions.js', async importOriginal => ({
  ...await importOriginal<object>(),
  loadProvisionalWeights: () => ({ network: { moderator_recent_exchange_max_chars: 71, moderator_context_recent_claims: 72, moderator_context_strongest_claims: 73, moderator_context_unaddressed_claims: 74 } }),
}));

import { runModeratorSelection } from './orchestration.js';
import type { ModeratorSelectionInput, ModeratorSelectionCallbacks } from './orchestration.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const { pins, show, errorText, answer, later, difference } = h;

const said = (speaker: string, content = 'words', more: Json = {}): Json => ({ id: `${speaker}-said`, type: 'statement', speaker, content, ...more });

/** Everything one case can change: the scripted answers, the input and the optional callbacks. */
function setup() {
  const script: Json = {
    initModeratorState: () => ({ fresh: true, round: 0, phase: 'none', health_history: [], consecutive_decline: 2, intervention_history: [] }),
    validateRecommendation: (sel: Json) => ({ proceed: true, validated_move: sel.suggested_move, validated_family: 'family', validated_target: sel.target_debater ?? 'safetyist' }),
    computeDebateHealthScore: () => ({ value: 0.6, trend: 9, consecutive_decline: 9 }),
    computeTriggerEvaluationContext: { trigger: 1 },
    formatTriggerContext: 'TRIGGERS',
    buildIntervention: (v: Json, text: string, reason: string, evidence: Json, original?: string) => ({ family: v.validated_family, move: v.validated_move, force: 'force', burden: 'burden', target_debater: v.validated_target, trigger_reason: reason, source_evidence: evidence, prerequisite_applied: 'prerequisite', original_claim_text: original, text }),
    buildInterventionBriefInjection: 'BRIEF',
    getConcludingResponder: 'skeptic',
    shouldFirePolicyChallenge: null,
    detectCruxFocusTrigger: null,
    buildCruxFocusInterventionText: 'CRUX TEXT',
    moderatorSelectionPrompt: 'SELECT PROMPT',
    moderatorInterventionPrompt: 'INTERVENE PROMPT',
    selectReframingMetaphor: { source: 'garden' },
    formatArgumentNetworkContext: '<network>',
    formatUnansweredClaimsHint: '<ledger>',
    formatSpecifyHint: '<specify>',
    formatRecentTranscript: (_t: unknown, _c: unknown, count: number) => `RECENT ${count}`,
    applyEngineFloor: (sel: Json) => ({ ...sel, floor: 'applied' }),
    runPropositionalGate: { passed: true, anchor_source: 'anchor', taxonomy_overlap: { overlap_count: 2 }, entity_preservation: { missing_entities: ['EU'], missing_thresholds: ['5%'] } },
    priorCommitTexts: ['earlier commit'],
    latestTurnOf: 'latest turn',
    selection: { responder: 'Safetyist', focus_point: 'The focus', addressing: 'skeptic', agreement_detected: false, drift_detected: 1, intervene: true, suggested_move: 'PIN', target_debater: 'SKEPTIC', trigger_reasoning: 'the reason', trigger_evidence: { signal_name: 'signal', source_claim: 'claim', source_round: 2 }, dialectical_diagnostic: { focused_crux: ' Crux ', disagreement_type: 'Causal' } },
    intervention: { text: 'Please answer.', original_claim_text: 'The original claim' },
    aborted: false,
    embedding: (text: string) => [text.length],
  };
  const input: Json = {
    camps: BUILTIN_AI_CONTEXT, round: 5, phase: 'argumentation', activePovers: ['accelerationist', 'safetyist', 'skeptic'], totalRounds: 9, model: 'quick-model', audience: 'policymakers',
    sourceDocSummary: 'SOURCE', resolution: 'The resolution', resolutionClauses: ['first', 'second'],
    topicDriftState: { phaseMeanSimilarity: 0.4567, driftWarning: true, coveredClauses: [1], uncoveredClauses: [2, 3], consecutiveOffClause: 1 },
    transcript: [
      { id: 'o1', type: 'opening', speaker: 'accelerationist', content: 'Opening', taxonomy_refs: [{ node_id: 'acc-1' }, { node_id: 'acc-2' }] },
      said('safetyist', 'One', { taxonomy_refs: [{ node_id: 'acc-1' }], metadata: { debate_phase: 'argumentation', move_types: ['CONCEDE', { move: 'DISTINGUISH' }] } }),
      said('skeptic', 'Two', { metadata: { debate_phase: 'argumentation', move_types: ['CONCEDE', 'DISTINGUISH'] } }),
      { id: 's1', type: 'system', speaker: 'system', content: 'A note' }, said('user', 'Asked'), said('moderator', 'Asked too'),
      said('accelerationist', 'Three', { metadata: { debate_phase: 'argumentation' } }),
    ],
    contextSummaries: [{ up_to_entry_id: 'o1', summary: 'S' }],
    argumentNetwork: {
      nodes: [
        { id: 'AN-1', speaker: 'accelerationist', text: 'Strong', computed_strength: 0.9, bdi_category: 'intention' },
        { id: 'AN-2', speaker: 'safetyist', text: 'Weak', computed_strength: 0.2, bdi_category: 'belief', bdi_confidence: 0.3, scoring_method: 'unscored' },
        { id: 'AN-3', speaker: 'stranger', text: 'Middle', computed_strength: 0.5, bdi_confidence: 0.5 },
        { id: 'AN-4', speaker: 'skeptic', text: 'Answered', computed_strength: 0.95 }, { id: 'AN-5', speaker: 'skeptic', text: 'No strength' },
      ],
      edges: [{ source: 'AN-1', target: 'AN-4', argumentation_scheme: 'ARGUMENT_FROM_METAPHOR', warrant: 'river' }, { source: 'AN-2', target: 'AN-4', argumentation_scheme: 'OTHER' }],
    },
    convergenceSignals: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }],
    unansweredLedger: [{ claim_id: 'AN-1', addressed_round: 3 }],
    gapInjections: [{ round: 1, transcript_entry_id: 'g1' }, { round: 3, transcript_entry_id: 'g3' }],
    commitments: { accelerationist: { conceded: ['a'] }, safetyist: { conceded: ['b'] }, skeptic: { conceded: [] } },
    poverInfo: { accelerationist: { label: 'Accelerationist' }, safetyist: { label: 'Safetyist' }, skeptic: { label: 'Skeptic' } },
    cruxTracker: [{ id: 'crux-1' }], claimTexts: { 'AN-1': 'Strong' }, nodeEmbeddings: { 'acc-1': { vector: [1] } },
  };
  return { script, input, canAbort: true, canEmbed: true };
}
type Setup = ReturnType<typeof setup>;

const reply = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));

async function run(change: (s: Setup) => void): Promise<string[]> {
  const s = setup();
  change(s);
  pins.log.length = 0;
  pins.script = s.script;
  pins.named = new Map([[s.input.transcript, 'transcript'], [s.input.nodeEmbeddings, 'node embeddings']]);
  const log = pins.log;
  const callbacks = {
    generate: async (...args: unknown[]) => { log.push(`AI ${args.map(show).join(' | ')}`); later(); return reply(answer(args[0] === 'SELECT PROMPT' ? 'selection' : 'intervention')); },
    addEntry: (entry: Json) => { log.push(`ENTRY ${show(entry)}`); return 'added'; },
    progress: (...args: unknown[]) => { log.push(`PROGRESS ${args.map(show).join(' | ')}`); },
    warn: (context: string, err: unknown, recovery: string) => { log.push(`WARN ${context} | ${errorText(err)} | ${recovery}`); },
    formatEdgeContext: h.stand('formatEdgeContext'),
    ...(s.canAbort ? { isAborted: h.stand('aborted') } : {}),
    ...(s.canEmbed ? { computeEmbedding: async (text: string) => { log.push(`EMBED ${text.length} ${text.slice(0, 40)}`); return answer('embedding', text); } } : {}),
  };
  s.script.formatEdgeContext ??= { text: '<edges>', edges_used: ['edge'] };
  const result: string[] = [];
  try {
    const got = await runModeratorSelection(s.input as unknown as ModeratorSelectionInput, callbacks as unknown as ModeratorSelectionCallbacks);
    result.push(...Object.entries(got).map(([k, v]) => `RESULT ${k} ${v instanceof Error ? errorText(v) : show(v)}`));
  } catch (e) { result.push(`THROW ${errorText(e)}`); }
  return [...log, ...result, `LEFT existingModState ${show(s.input.existingModState)}`];
}

const refused = (message: string) => () => { throw new TypeError(message); };
const rejected = (sel: Json) => ({ proceed: false, validated_move: sel.suggested_move, validated_family: 'family', validated_target: 'safetyist' });
const conclude = (s: Setup) => { s.input.phase = 'concluding'; };
const policy = (s: Setup) => { s.script.shouldFirePolicyChallenge = 'safetyist'; };
const crux = (s: Setup) => { s.script.detectCruxFocusTrigger = { cruxId: 'crux-1', description: 'Is it safe?', disagreementType: 'EMPIRICAL', roundsEngaged: 4, speakersInvolved: ['skeptic', 'safetyist'] }; };
const revoice = (s: Setup) => { s.script.selection.suggested_move = 'REVOICE'; };
const noMove = (s: Setup) => { s.script.selection.intervene = false; };
/** Concluding, no COMMIT due, four full rounds, two concessions, nothing outstanding: agreement stands. */
const agree = (s: Setup) => {
  conclude(s);
  s.script.getConcludingResponder = null;
  s.script.selection.agreement_detected = true;
  s.input.transcript = Array.from({ length: 12 }, (_, i) => said(s.input.activePovers[i % 3], `Turn ${i}`));
};

const cases: Record<string, (s: Setup) => void> = {
  // The state, the turn counts and the health score
  'state: carried over from the last round': s => { s.input.existingModState = { kept: true, round: 4, phase: 'opening', health_history: [{ value: 0.1 }, { value: 0.5 }], consecutive_decline: 1, intervention_history: [] }; },
  'counts: a speaker known by its label': s => { s.input.poverInfo.alias = { label: 'safetyist' }; s.input.transcript.push(said('alias'), said('nobody')); },
  'bare input': s => { for (const k of ['argumentNetwork', 'convergenceSignals', 'unansweredLedger', 'gapInjections', 'commitments', 'cruxTracker', 'resolution', 'resolutionClauses', 'topicDriftState', 'nodeEmbeddings', 'claimTexts']) delete s.input[k]; s.canAbort = false; s.canEmbed = false; },
  'network: empty': s => { s.input.argumentNetwork = { nodes: [], edges: [] }; },
  'network: nothing scored': s => { for (const n of s.input.argumentNetwork.nodes) delete n.computed_strength; },
  'network: everything answered': s => { s.input.argumentNetwork.edges = s.input.argumentNetwork.nodes.map((n: Json) => ({ source: 'AN-1', target: n.id })); },
  'network: more than five unanswered': s => { s.input.argumentNetwork.nodes.push(...[1, 2, 3, 4].map(i => ({ id: `AN-1${i}`, speaker: 'skeptic', text: `t${i}`, computed_strength: i / 10 }))); },
  'gap: none given': s => { s.input.gapInjections = []; },
  'gap: without an entry': s => { s.input.gapInjections = [{ round: 3 }]; },
  'gap: without a round': s => { s.input.gapInjections = [{ transcript_entry_id: 'g' }]; },
  'metaphor: before round four': s => { s.input.round = 3; },
  'metaphor: not stalling': s => { s.input.transcript[2].metadata.move_types = ['CONCEDE']; },
  'metaphor: not stalling, but an agreement was noted': s => { s.input.transcript[2].metadata.move_types = ['CONCEDE']; s.input.transcript[3].content = 'broad agreement'; },
  'metaphor: no moves at all': s => { for (const e of s.input.transcript) delete e.metadata; },
  'anchoring: no clauses, no drift': s => { s.input.resolutionClauses = []; delete s.input.topicDriftState; },
  'anchoring: off clause twice, no warning, nothing measured or covered': s => { s.input.topicDriftState = { driftWarning: false, coveredClauses: [], uncoveredClauses: [3], consecutiveOffClause: 2 }; },
  'anchoring: off clause once, no warning': s => { s.input.topicDriftState = { phaseMeanSimilarity: 1, driftWarning: false, coveredClauses: [1, 2], uncoveredClauses: [3], consecutiveOffClause: 1 }; },
  'anchoring: warning, everything covered': s => { s.input.topicDriftState.uncoveredClauses = []; },

  // The closing COMMIT
  'commit': conclude,
  'commit: earlier commits counted once per debater': s => { conclude(s); s.input.existingModState = { health_history: [], consecutive_decline: 0, intervention_history: [{ move: 'COMMIT', target: 'safetyist' }, { move: 'COMMIT', target: 'safetyist' }, { move: 'PIN', target: 'skeptic' }] }; },
  'commit: no resolution, unknown seat': s => { conclude(s); delete s.input.resolution; delete s.input.poverInfo.stranger; s.script.getConcludingResponder = 'stranger'; },
  'commit: not allowed': s => { conclude(s); s.script.validateRecommendation = rejected; },
  'commit: blank text': s => { conclude(s); s.script.intervention = { text: '  ' }; },
  'commit: no text': s => { conclude(s); s.script.intervention = {}; },
  'commit: text is a number': s => { conclude(s); s.script.intervention = { text: 42 }; },
  'commit: request fails': s => { conclude(s); s.script.intervention = new RangeError('no quota'); },
  'commit: request fails without an Error': s => { conclude(s); s.script.intervention = () => { throw 'plain text'; }; },
  'commit: slow model': s => { conclude(s); s.input.model = 'slow-model'; },
  'concluding, everyone has committed': s => { conclude(s); s.script.getConcludingResponder = null; },
  'concluding, socratic': s => { conclude(s); s.input.dialecticalStyle = 'socratic'; },

  // The policy challenge
  'policy': policy,
  'policy: no network, no signals': s => { policy(s); delete s.input.argumentNetwork; delete s.input.convergenceSignals; },
  'policy: unknown seat': s => { policy(s); s.script.shouldFirePolicyChallenge = 'stranger'; },
  'policy: not allowed': s => { policy(s); s.script.validateRecommendation = rejected; },
  'policy: blank text': s => { policy(s); s.script.intervention = { text: ' ' }; },
  'policy: no text': s => { policy(s); s.script.intervention = {}; },
  'policy: text is a number': s => { policy(s); s.script.intervention = { text: 42 }; },
  'policy: request fails': s => { policy(s); s.script.intervention = new RangeError('no quota'); },
  'policy: slow model': s => { policy(s); s.input.model = 'slow-model'; },

  // The crux focus
  'crux': crux,
  'crux: already in focus, unknown seat': s => { crux(s); s.script.detectCruxFocusTrigger.speakersInvolved = ['stranger']; s.input.existingModState = { health_history: [], consecutive_decline: 0, intervention_history: [], crux_focused_ids: ['crux-1'] }; },
  'crux: another one was in focus': s => { crux(s); s.input.existingModState = { health_history: [], consecutive_decline: 0, intervention_history: [], crux_focused_ids: ['crux-0'] }; },
  'crux: not allowed': s => { crux(s); s.script.validateRecommendation = rejected; },
  'crux: building it fails, a normal selection follows': s => { crux(s); s.script.buildCruxFocusInterventionText = refused('bad crux'); },
  'crux: building it fails, and the selection is unreadable': s => { crux(s); s.script.buildCruxFocusInterventionText = refused('bad crux'); s.script.selection = 'no json'; },

  // The model picks
  'select: slow model': s => { s.input.model = 'slow-model'; },
  'select: the request fails': s => { s.script.selection = new RangeError('no quota'); },
  'select: stopped by the user': s => { s.script.aborted = true; },
  'select: unreadable answer': s => { s.script.selection = 'no json'; },
  'select: empty answer': s => { s.script.selection = {}; },
  'select: empty answer, no engine floor': s => { s.script.selection = {}; s.script.applyEngineFloor = (sel: Json) => ({ ...sel, responder: undefined }); },
  'select: unknown debater': s => { s.script.selection.responder = 'Nobody'; s.script.selection.target_debater = 'Nobody'; noMove(s); },
  'select: no intervention': noMove,
  'select: talmudic': s => { s.input.moderatorMode = 'talmudic'; },
  'select: socratic, nothing usable in the diagnostic': s => { s.input.moderatorMode = 'socratic'; s.script.selection.dialectical_diagnostic = { focused_crux: ' ', disagreement_type: 7, unresolved_outcome: 'u'.repeat(2001) }; },
  'select: the engine floor fails': s => { s.script.applyEngineFloor = refused('bad floor'); },

  // Agreement
  'agreement': agree,
  'agreement: no debater, focus or move named': s => { agree(s); s.script.selection = { agreement_detected: true, focus_point: '' }; },
  'agreement: too early': s => { agree(s); s.input.transcript.pop(); },
  'agreement: not in the closing phase': s => { agree(s); s.input.phase = 'argumentation'; },
  'agreement: only one has conceded': s => { agree(s); s.input.commitments = { accelerationist: { conceded: ['a'] }, safetyist: {}, skeptic: { conceded: 'text' } }; },
  'agreement: no commitments, no ledger': s => { agree(s); delete s.input.commitments; delete s.input.unansweredLedger; },
  'agreement: a claim is unanswered': s => { agree(s); s.input.unansweredLedger.push({ claim_id: 'AN-2' }); },

  // The intervention after the pick
  'intervene: not allowed': s => { s.script.validateRecommendation = rejected; },
  'intervene: no reasoning or evidence, unknown seat': s => { delete s.script.selection.trigger_reasoning; delete s.script.selection.trigger_evidence; s.script.validateRecommendation = () => ({ proceed: true, validated_move: 'PIN', validated_family: 'family', validated_target: 'stranger' }); },
  'intervene: slow model': s => { s.input.model = 'slow-model'; },
  'intervene: stopped by the user': s => { let asked = 0; s.script.aborted = () => ++asked === 2; },
  'intervene: no text, so the raw answer is used': s => { s.script.intervention = { other: 1 }; },
  'intervene: text is a number': s => { s.script.intervention = { text: 42 }; },
  'intervene: blank text': s => { s.script.intervention = { text: ' ' }; },
  'intervene: request fails': s => { s.script.intervention = new RangeError('no quota'); },
  'revoice: keeps the meaning': revoice,
  'revoice: loses the meaning': s => { revoice(s); s.script.runPropositionalGate.passed = false; },
  'revoice: loses the anchor only': s => { revoice(s); Object.assign(s.script.runPropositionalGate, { passed: false, entity_preservation: { missing_entities: [], missing_thresholds: [] } }); },
  'revoice: long texts, no network': s => { revoice(s); s.script.intervention = { text: 'x'.repeat(301), original_claim_text: 'y'.repeat(301) }; delete s.input.argumentNetwork; },
  'revoice: blank text': s => { revoice(s); s.script.intervention.text = ' '; },
  'revoice: original claim is not text': s => { revoice(s); s.script.intervention.original_claim_text = 5; },
  'revoice: no embedder': s => { revoice(s); s.canEmbed = false; },
  'revoice: no node embeddings': s => { revoice(s); delete s.input.nodeEmbeddings; },
  'revoice: the check fails': s => { revoice(s); s.script.embedding = refused('no embedder'); },

  // Who speaks when nothing decides it
  'turn: the last speaker was picked': s => { noMove(s); s.script.selection.responder = 'accelerationist'; },
  'turn: the last speaker was picked, someone has not spoken': s => { noMove(s); s.input.round = 2; s.script.selection.responder = 'accelerationist'; s.input.transcript = [said('safetyist'), said('accelerationist')]; },
  'turn: the last speaker is the only debater': s => { noMove(s); s.input.activePovers = ['accelerationist']; s.script.selection.responder = 'accelerationist'; },
  'turn: the last words were an opening, then the moderator, the user and the system': s => { noMove(s); s.input.round = 2; s.script.selection.responder = 'skeptic'; s.input.transcript = [said('safetyist'), said('accelerationist'), { ...said('skeptic'), type: 'opening' }, said('moderator'), said('user'), said('system'), { ...said('safetyist'), type: 'note' }]; },
  'turn: nobody has spoken': s => { noMove(s); s.input.round = 1; s.input.transcript = []; s.script.selection.responder = 'Nobody'; },
  'turn: one debater is far behind': s => { noMove(s); s.input.round = 3; s.input.transcript = [said('safetyist'), said('accelerationist'), said('safetyist'), said('accelerationist')]; },
  'turn: one debater is far behind, before round three': s => { noMove(s); s.input.round = 2; s.input.transcript = [said('safetyist'), said('accelerationist'), said('safetyist'), said('accelerationist')]; },
  'turn: one debater is far behind, but the moderator intervened': s => { s.script.selection.target_debater = 'safetyist'; s.input.transcript = [said('safetyist'), said('accelerationist'), said('accelerationist'), said('safetyist')]; },
  'turn: one debater is at half the average': s => { noMove(s); s.input.transcript = [...Array.from({ length: 6 }, () => said('safetyist')), said('skeptic'), ...Array.from({ length: 6 }, () => said('accelerationist'))]; },
};

describe('runModeratorSelection characterization (t/3656)', () => {
  let stop: () => void;
  beforeEach(() => { stop = h.watchOutput(); });
  afterEach(() => stop());

  it('the model picks a debater and intervenes', async () => { expect((await run(() => {})).join('\n')).toMatchSnapshot(); });

  it.each(Object.keys(cases))('%s', async name => {
    const base = await run(() => {});
    h.restartClock();
    expect(difference(base, await run(cases[name]))).toMatchSnapshot();
  });
});
