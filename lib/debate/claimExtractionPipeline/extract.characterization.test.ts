// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Characterization pins for extractClaims (t/3655), written against the original before its complexity refactor.
 *
 * The function drives other modules, so those are stand-ins with scripted answers. Each case pins every call in order
 * with its arguments, every AI request, log record, console warning and diagnostic, and the debate as it was left.
 * The first case is pinned whole; the others change one thing and pin only the lines that differ (`+` new, `-` gone).
 * A wanted change: re-run with `-u` and read the diff.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Json = Record<string, any>;

const h = vi.hoisted(() => {
  const state = { log: [] as string[], script: {} as Record<string, any> };
  const show = (value: unknown): string => JSON.stringify(value, (_k, v) => {
    if (v === undefined) return '(undefined)';
    if (typeof v === 'number' && !Number.isFinite(v)) return `(${v})`;
    if (typeof v === 'function') return '(function)';
    if (v?.hasPackLayout) return `(camps ${v.id})`;
    if (v instanceof Map) return { map: [...v] };
    if (v instanceof Set) return { set: [...v] };
    return v;
  }) ?? '(undefined)';
  /** A stand-in that notes its call and gives the scripted answer: a value, or a function of the arguments. */
  const stand = (name: string) => (...args: unknown[]) => {
    state.log.push(`CALL ${name} ${args.map(show).join(' | ')}`);
    const answer = state.script[name];
    return typeof answer === 'function' ? answer(...args) : answer;
  };
  return { state, show, stand };
});

vi.mock('../argumentNetwork.js', async importOriginal => ({
  ...await importOriginal<object>(),
  extractClaimsPrompt: h.stand('extractClaimsPrompt'), classifyClaimsPrompt: h.stand('classifyClaimsPrompt'), updateUnansweredLedger: h.stand('updateUnansweredLedger'),
  processExtractedClaims: h.stand('processExtractedClaims'), computeClaimTaxonomyAttribution: h.stand('computeClaimTaxonomyAttribution'), pickEntailmentSample: h.stand('pickEntailmentSample'),
}));
vi.mock('../argumentNetwork/claimItems.js', async importOriginal => ({ ...await importOriginal<object>(), citedItemsFor: h.stand('citedItemsFor') }));
vi.mock('./priorClaimsSelector.js', async importOriginal => ({ ...await importOriginal<object>(), selectPriorClaims: h.stand('selectPriorClaims') }));
vi.mock('../phaseTransitions.js', async importOriginal => ({ ...await importOriginal<object>(), loadProvisionalWeights: () => ({ network: { prior_claims_older_top_k: 77 } }) }));
vi.mock('../qbaf.js', async importOriginal => ({ ...await importOriginal<object>(), computeQbafStrengths: h.stand('computeQbafStrengths'), computeQbafConvergence: h.stand('computeQbafConvergence') }));
vi.mock('../convergenceSignals.js', async importOriginal => ({
  ...await importOriginal<object>(),
  computeConvergenceSignals: h.stand('computeConvergenceSignals'), boostConvergenceOnConcession: h.stand('boostConvergenceOnConcession'), boostConvergenceFromTaxonomyEdges: h.stand('boostConvergenceFromTaxonomyEdges'),
}));
vi.mock('../cruxResolution.js', async importOriginal => ({ ...await importOriginal<object>(), detectConcessionCascade: h.stand('detectConcessionCascade'), transitionCrux: h.stand('transitionCrux'), updateCruxTracker: h.stand('updateCruxTracker') }));
vi.mock('../processReward.js', async importOriginal => ({ ...await importOriginal<object>(), computeProcessReward: h.stand('computeProcessReward') }));
vi.mock('../exclusionGuard.js', async importOriginal => ({ ...await importOriginal<object>(), checkClaimExclusionBoundary: h.stand('checkClaimExclusionBoundary'), EXCLUSION_RATIO_THRESHOLD: 0.77 }));
vi.mock('../prompts.js', async importOriginal => ({ ...await importOriginal<object>(), entailmentRepairPrompt: h.stand('entailmentRepairPrompt'), cruxRefreshPrompt: h.stand('cruxRefreshPrompt') }));
vi.mock('../../ai-client/usageRegistry.js', async importOriginal => ({ ...await importOriginal<object>(), callByUsage: h.stand('callByUsage') }));
vi.mock('./nliDirectionGate.js', async importOriginal => ({ ...await importOriginal<object>(), runNliDirectionGate: h.stand('runNliDirectionGate') }));

import { extractClaims } from './extract.js';
import type { ClaimExtractionContext } from './context.js';
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
import { FlightRecorder, getGlobalRecorder, setGlobalRecorder } from '../../flight-recorder/index.js';

const STATEMENT = 'Audits should come first. Slow releases protect people.';

const taxonomyNode = (id: string): Json => ({ id, label: `Label ${id}`, description: `Core of ${id}. Encompasses: more.`, category: 'Beliefs' });

/** Everything one case can change: the scripted answers, the debate, the taxonomy, the engine and the arguments. */
function setup() {
  const claims = [{ text: 'Audits should come first.', responds_to: [{ argumentation_scheme: 'ANALOGY' }, {}] }, { text: 'Slow releases protect people.' }, { text: 'Rejected claim.', responds_to: [{ argumentation_scheme: 'VALUES' }] }];
  const script: Json = {
    citedItemsFor: [{ id: 'saf-beliefs-001', text: 'cited' }],
    selectPriorClaims: (all: Json[]) => ({ claims: all.slice(0, 1) }),
    extractClaimsPrompt: 'EXTRACT PROMPT',
    classifyClaimsPrompt: 'CLASSIFY PROMPT.',
    entailmentRepairPrompt: 'ENTAILMENT PROMPT',
    cruxRefreshPrompt: 'CRUX PROMPT',
    processExtractedClaims: async () => ({
      newNodes: [
        { id: 'AN-3', speaker: 'safetyist', text: 'Audits should come first.', source_entry_id: 'e3', base_strength: 0.7, bdi_category: 'belief', attribution_text_genus: 'Audits first', bdi_sub_scores: { a: 1 } },
        { id: 'AN-4', speaker: 'safetyist', text: 'Slow releases protect people.', source_entry_id: 'e3', base_strength: 0.4 },
      ],
      newEdges: [{ id: 'E-2', source: 'AN-3', target: 'AN-1', type: 'attacks', weight: 0.9, attack_type: 'rebut' }],
      commitments: { asserted: ['new asserted'], conceded: ['new conceded'], challenged: ['new challenged'] },
      accepted: [{ id: 'AN-3', text: 'a' }, { id: 'AN-4', text: 'b' }], rejected: [{ text: 'c', reason: 'low_overlap' }],
      rejectionReasons: { low_overlap: 1 }, rejectedOverlapPcts: [4], maxOverlapVsExisting: 0.33,
    }),
    pickEntailmentSample: (nodes: Json[]) => [nodes[0]],
    computeClaimTaxonomyAttribution: (nodes: Json[]) => {
      nodes[0].claim_taxonomy_attribution = { primary_ref: 'saf-beliefs-001', attribution_confidence: 0.9 };
      if (nodes[1]) nodes[1].claim_taxonomy_attribution = { primary_ref: 'saf-beliefs-002', attribution_confidence: 0.6 };
      return { attributed: 2, unattributed: 0, missing_embedding: 1, novel_argument: 0, decisions: [{ claim_id: 'AN-3', primary_ref: 'saf-beliefs-001', secondary_refs_count: 2 }, { claim_id: 'AN-4', primary_ref: 'saf-beliefs-002', secondary_refs_count: 1 }] };
    },
    runNliDirectionGate: { opposingIds: new Set(['AN-4']), counts: { opposes: 1, agrees: 1 } },
    checkClaimExclusionBoundary: [{ claim_id: 'AN-3', node_id: 'saf-beliefs-001' }],
    computeQbafStrengths: { iterations: 50, converged: false, oscillationDetected: true, dampingLevel: 2, strengths: new Map([['AN-1', 0.6], ['AN-3', 0.75], ['AN-4', NaN]]) },
    computeQbafConvergence: (ids: string[]) => (ids.includes('AN-1') ? 0.42 : undefined),
    computeConvergenceSignals: { entry_id: 'e3', round: 3, speaker: 'safetyist', concession_opportunity: { outcome: 'taken' } },
    boostConvergenceOnConcession: ['issue-1'],
    boostConvergenceFromTaxonomyEdges: ['issue-1', 'issue-2'],
    detectConcessionCascade: { detected: true, concessions: [{ speaker: 'accelerationist', entry_id: 'e1' }, { speaker: 'safetyist', entry_id: 'gone' }] },
    transitionCrux: (crux: Json, state: string) => ({ ...crux, state }),
    computeProcessReward: { score: 0.55, components: { novelty: 0.5 } },
    updateUnansweredLedger: [{ claim_id: 'AN-1' }],
    updateCruxTracker: (tracker: unknown) => tracker ?? [],
    callByUsage: { text: '{"crux_verdicts":[]}' },
    'Claim extraction': JSON.stringify({ claims }),
    'Entailment check': JSON.stringify({ verdict: 'partial', explanation: 'too strong', repaired_claim: 'Audits should probably come first.' }),
    'crux refresh': JSON.stringify({
      crux_verdicts: [{ id: 'AN-1', verdict: 'resolved', reason: 'agreed' }, { id: 'AN-7', verdict: 'superseded', reason: 'moved on' }, { id: 'AN-2', verdict: 'active', reason: 'no' }, { id: 'AN-99', verdict: 'resolved', reason: 'unknown id' }],
      emerging_cruxes: [{ description: 'new', speakers_involved: [], disagreement_type: 'EMPIRICAL', reason: 'r' }],
    }),
    embedding: (text: string) => ({ vector: [text.length, 1] }),
  };
  const session: Json = {
    id: 'debate-1', phase: 'argumentation', audience: 'policymakers',
    topic: { final: 'The topic', text: 'Topic text', embedding: [1, 0], clause_embeddings: [[0, 1]] },
    transcript: [
      { id: 'e1', type: 'statement', speaker: 'accelerationist', content: 'I accept that point.' },
      { id: 'e2', type: 'statement', speaker: 'safetyist', content: 'Earlier words.', metadata: { move_types: ['REBUT'] } },
      { id: 'e3', type: 'statement', speaker: 'safetyist', content: STATEMENT, taxonomy_refs: [{ node_id: 'saf-beliefs-001' }, { node_id: 'saf-beliefs-002' }], metadata: { move_types: ['CONCEDE', 'EXTEND'], debate_phase: 'confrontation' } },
    ],
    argument_network: {
      nodes: [{ id: 'AN-1', speaker: 'accelerationist', text: 'Speed matters.', source_entry_id: 'e1', base_strength: 0.5 }, { id: 'AN-2', speaker: 'safetyist', text: 'No strength yet.', source_entry_id: 'e2' }],
      edges: [{ id: 'E-1', source: 'AN-2', target: 'AN-1', type: 'supports' }],
    },
    commitments: { safetyist: { asserted: ['old asserted'], conceded: [], challenged: [] } },
    diagnostics: { overview: { claims_accepted: 10, claims_rejected: 20 }, entries: {} },
    convergence_tracker: { last_updated_turn: 1, issues: [{ id: 'issue-1', claim_ids: ['AN-1'], convergence: 0.5, history: [] }, { id: 'issue-2', claim_ids: ['AN-2'], convergence: 0.5, history: [] }] },
    convergence_signals: [{ entry_id: 'e1', speaker: 'accelerationist' }],
    qbaf_timeline: [{ turn: 1, strengths: { 'AN-1': 0.4 } }], max_qbaf_damping_level: 1, qbaf_runs_total: 4, qbaf_runs_oscillated: 1,
    crux_tracker: [
      { id: 'AN-1', state: 'engaged', description: 'Is speed safe?', support_polarity: 0.1, disagreement_type: 'VALUES', attacking_claim_ids: ['AN-3'] },
      { id: 'AN-2', state: 'resolved', description: 'Old', attacking_claim_ids: ['AN-5', 'AN-3'] },
      { id: 'AN-7', state: 'identified', description: 'Third', attacking_claim_ids: [] },
    ],
    turn_validations: { e3: { final: { outcome: 'pass' } } },
    turn_embeddings: { stale: [9], e1: [1, 1] },
    unanswered_claims_ledger: [{ claim_id: 'old' }],
  };
  const taxonomy: Json = {
    accelerationist: { nodes: [taxonomyNode('acc-beliefs-001')] }, safetyist: { nodes: [taxonomyNode('saf-beliefs-001'), taxonomyNode('saf-beliefs-002')] }, skeptic: { nodes: [taxonomyNode('skp-beliefs-001')] },
    embeddings: { 'saf-beliefs-001': { pov: 'safetyist', vector: [1, 0], exclusion_vector: [0, 1] }, 'saf-beliefs-002': { pov: 'safetyist', vector: [0, 1] } },
    edges: { edges: [{ source: 'acc-beliefs-001', target: 'saf-beliefs-001', type: 'CONVERGES_WITH' }] }, syntheticStatements: { s: 1 },
  };
  return { script, session, taxonomy, config: { vocabulary: { colloquialTerms: ['term'] } } as Json, situations: [] as Json[], embeds: true, refs: ['saf-beliefs-001', 'saf-beliefs-002'], debaterClaims: undefined as Json[] | undefined };
}
type Setup = ReturnType<typeof setup>;

const later = () => vi.setSystemTime(Date.now() + 250);
const errorText = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

/** The scripted text for one AI request; an Error is thrown instead. */
function answer(name: string, ...args: unknown[]): any {
  const scripted = h.state.script[name];
  const value = typeof scripted === 'function' ? scripted(...args) : scripted;
  if (value instanceof Error) throw value;
  return value;
}

async function run(change: (s: Setup) => void): Promise<string[]> {
  const s = setup();
  change(s);
  h.state.log.length = 0;
  h.state.script = s.script;
  const log = h.state.log;
  const ctx = {
    camps: BUILTIN_AI_CONTEXT, session: s.session, config: s.config, taxonomy: s.taxonomy,
    adapter: {
      ...(s.embeds ? { computeQueryEmbedding: async (text: string) => { log.push(`EMBED ${text.length} ${text.slice(0, 60)}`); return answer('embedding', text); } } : {}),
      generateText: async (prompt: string, model: string, options: unknown) => { log.push(`AI generateText ${prompt} | ${model} | ${h.show(options)}`); later(); return answer('crux refresh'); },
    },
    generateWithEvaluator: async (...args: unknown[]) => { log.push(`AI evaluator ${args.map(h.show).join(' | ')}`); later(); return answer(args[1] as string); },
    resolveStageModel: (key: string) => `${key}-model`,
    addEntry: (entry: Json) => { log.push(`ENTRY ${h.show(entry)}`); return { ...entry, id: 'added' }; },
    recordDiagnostic: (id: string, data: Json) => { log.push(`DIAGNOSTIC ${id} ${h.show(data)}`); s.session.diagnostics.entries[id] = { ...s.session.diagnostics.entries[id], ...data }; },
    warn: (operation: string, error: unknown, recovery: string) => { log.push(`WARN ${operation} | ${errorText(error)} | ${recovery}`); },
    getKnownNodeIds: () => new Set(['known-1']), resolveRef: (id: string) => id, getActivatedSituations: () => s.situations, entailmentRng: () => 0.5,
  } as unknown as ClaimExtractionContext;
  try {
    await extractClaims(ctx, STATEMENT, 'safetyist', 'e3', s.refs, s.debaterClaims as Parameters<typeof extractClaims>[5]);
  } catch (e) { log.push(`THROW ${errorText(e)}`); }
  return [...log, ...Object.entries(s.session).map(([k, v]) => `LEFT ${k} ${h.show(v)}`)];
}

/** What a line is about: its first two words. */
const topic = (line: string): string => line.split(' ').slice(0, 2).join(' ');

/** The parts of a line that changed, each as `@piece before[old => new]`, by the longest run of pieces both lines share. */
function changedPart(was: string, now: string): string {
  const cut = (line: string) => line.split(/(?<=[,{}[\]|])/);
  const [a, b] = [cut(was), cut(now)];
  const shared = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) shared[i][j] = a[i] === b[j] ? shared[i + 1][j + 1] + 1 : Math.max(shared[i + 1][j], shared[i][j + 1]);
  const parts: string[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; continue; }
    const [oldFrom, newFrom] = [i, j];
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i] === b[j])) {
      if (j >= b.length || (i < a.length && shared[i + 1][j] >= shared[i][j + 1])) i++; else j++;
    }
    parts.push(`@${oldFrom} ${a[oldFrom - 1] ?? ''}[${a.slice(oldFrom, i).join('')} => ${b.slice(newFrom, j).join('')}]`);
  }
  return `~ ${topic(was)} ${parts.join(' … ')}`;
}

/** Lines only one side has, in order; a gone and a new line about the same thing show only the part that changed. A gone line is cut short: the base case shows it whole. */
function difference(base: string[], lines: string[]): string {
  const only = (a: string[], b: string[]) => { const rest = [...b]; return a.filter(line => { const i = rest.indexOf(line); if (i < 0) return true; rest.splice(i, 1); return false; }); };
  const gone = only(base, lines);
  const now = only(lines, base).map(line => {
    const i = gone.findIndex(g => topic(g) === topic(line));
    return i < 0 ? `+ ${line}` : changedPart(gone.splice(i, 1)[0], line);
  });
  const order = base.filter(l => lines.includes(l)).join('\n') === lines.filter(l => base.includes(l)).join('\n') ? [] : ['! the shared lines come in another order'];
  return [...order, ...gone.map(l => `- ${l.slice(0, 70)}`), ...now].join('\n') || '(nothing changes)';
}

const noNodes = async () => ({ newNodes: [], newEdges: [], commitments: { asserted: [], conceded: [], challenged: [] }, accepted: [], rejected: [], rejectionReasons: {}, rejectedOverlapPcts: [], maxOverlapVsExisting: 0 });
const refused = (message: string) => { throw new TypeError(message); };

const cases: Record<string, (s: Setup) => void> = {
  'the debater named its claims': s => { s.debaterClaims = [{ claim: 'c1', targets: ['AN-1', 'AN-2'] }, { claim: 'c2', targets: ['AN-2'] }]; },
  'the debater named no claims': s => { s.debaterClaims = []; },
  'an opening': s => { s.session.phase = 'opening'; },
  'an opening with named claims': s => { s.session.phase = 'opening'; s.debaterClaims = [{ claim: 'c1', targets: [] }]; },
  'request fails': s => { s.script['Claim extraction'] = new Error('no quota'); },
  'request fails with text, no metadata on the entry': s => { s.script['Claim extraction'] = () => { throw 'plain text'; }; delete s.session.transcript[2].metadata; },
  'request fails, entry gone': s => { s.script['Claim extraction'] = new Error('no quota'); s.session.transcript.pop(); },
  'answer is not JSON': s => { s.script['Claim extraction'] = 'sorry, no'; },
  'answer has no claims': s => { s.script['Claim extraction'] = '{}'; s.script.processExtractedClaims = noNodes; },
  'answer is cut short': s => { s.script['Claim extraction'] = '{"claims":[]} and'; s.script.processExtractedClaims = noNodes; },
  'answer has claims, all rejected': s => { s.script.processExtractedClaims = noNodes; },
  'activated situations': s => { s.situations = [{ id: 'sit-001', text: 't' }]; },
  'no vocabulary, no taxonomy edges': s => { delete s.config.vocabulary; delete s.taxonomy.edges; delete s.taxonomy.syntheticStatements; },
  'entailment: entailed, with a rewrite not used': s => { s.script['Entailment check'] = '{"verdict":"entailed","repaired_claim":"Unused."}'; },
  'entailment: not entailed': s => { s.script['Entailment check'] = '{"verdict":"not_entailed","repaired_claim":"Other words."}'; },
  'entailment: partial, no rewrite': s => { s.script['Entailment check'] = '{"verdict":"partial"}'; },
  'entailment: empty answer': s => { s.script['Entailment check'] = '{}'; },
  'entailment: first fails, second is checked': s => { s.script.pickEntailmentSample = (n: Json[]) => n; let i = 0; s.script['Entailment check'] = () => (i++ === 0 ? refused('bad check') : '{"verdict":"entailed"}'); },
  'entailment: none sampled': s => { s.script.pickEntailmentSample = []; },
  'embedding: not offered': s => { s.embeds = false; },
  'embedding: fails': s => { s.script.embedding = () => refused('no embedder'); },
  'embedding: empty vectors': s => { s.script.embedding = { vector: [] }; },
  'embedding: long texts are cut': s => { const make = s.script.processExtractedClaims; s.script.processExtractedClaims = async () => { const r = await make(); r.newNodes[0].text = 'x'.repeat(301); r.newNodes[0].attribution_text_genus = 'y'.repeat(301); return r; }; s.script.pickEntailmentSample = []; s.session.transcript[2].content = 'z'.repeat(1001); },
  'attribution: nothing demoted': s => { s.script.runNliDirectionGate = { opposingIds: new Set(), counts: {} }; },
  'attribution: demoted claims without attribution or decision': s => { s.script.computeClaimTaxonomyAttribution = {}; },
  'attribution: no refs on the statement': s => { s.refs = []; },
  'exclusion: none violated': s => { s.script.checkClaimExclusionBoundary = []; },
  'exclusion: no node has a vector': s => { delete s.taxonomy.embeddings['saf-beliefs-001'].exclusion_vector; s.script.runNliDirectionGate = { opposingIds: new Set(), counts: {} }; delete s.taxonomy.embeddings['saf-beliefs-002']; },
  'solver: converged, first run': s => { s.script.computeQbafStrengths = { iterations: 3, converged: true, oscillationDetected: false, dampingLevel: 0, strengths: new Map([['AN-3', 0.9]]) }; for (const k of ['max_qbaf_damping_level', 'qbaf_runs_total', 'qbaf_runs_oscillated', 'qbaf_timeline', 'convergence_tracker']) delete s.session[k]; },
  'solver: first oscillating run, no damping level reported before': s => { delete s.session.max_qbaf_damping_level; delete s.session.qbaf_runs_oscillated; },
  'solver: no damping level': s => { s.script.computeQbafStrengths = { iterations: 3, converged: true, strengths: new Map() }; },
  'solver: damping below the highest so far': s => { s.session.max_qbaf_damping_level = 5; },
  'solver: no node has a strength': s => { const make = s.script.processExtractedClaims; s.script.processExtractedClaims = async () => { const r = await make(); for (const n of r.newNodes) delete n.base_strength; return r; }; delete s.session.argument_network.nodes[0].base_strength; },
  'solver: no sub-scores': s => { const make = s.script.processExtractedClaims; s.script.processExtractedClaims = async () => { const r = await make(); delete r.newNodes[0].bdi_sub_scores; return r; }; },
  'the entry has no metadata': s => { delete s.session.transcript[2].metadata; },
  'the entry is gone': s => { s.session.transcript.pop(); },
  'turn embedding: already held': s => { s.session.turn_embeddings.e3 = [5]; },
  'turn embedding: none held, embedder fails': s => { delete s.session.turn_embeddings; s.script.embedding = () => refused('no embedder'); },
  'turn embedding: only the last 30 are kept': s => { s.session.transcript.unshift(...Array.from({ length: 28 }, (_, i) => ({ id: `f${i}`, type: 'system', speaker: 'system', content: 'x' }))); s.session.turn_embeddings = { f0: [0], f1: [1], e1: [2] }; },
  'signals: first of the debate': s => { delete s.session.convergence_signals; delete s.session.topic.embedding; delete s.session.topic.clause_embeddings; },
  'signals: no concession': s => { s.script.computeConvergenceSignals = { round: 3, concession_opportunity: { outcome: 'missed' } }; },
  'signals: nothing boosted': s => { s.script.boostConvergenceOnConcession = []; s.script.boostConvergenceFromTaxonomyEdges = []; },
  'signals: concession, no cruxes tracked': s => { delete s.session.crux_tracker; },
  'signals: no convergence tracker': s => { delete s.session.convergence_tracker; },
  'signals: computing them fails': s => { s.script.computeConvergenceSignals = () => refused('bad signals'); },
  'crux refresh: every crux is closed': s => { for (const c of s.session.crux_tracker) c.state = 'undecided'; },
  'crux refresh: no cascade': s => { s.script.detectConcessionCascade = { detected: false, concessions: [] }; },
  'crux refresh: through the usage registry': s => { s.config.usageDeps = { deps: 1 }; },
  'crux refresh: empty answer': s => { s.script['crux refresh'] = '{}'; },
  'crux refresh: verdicts is false': s => { s.script['crux refresh'] = '{"crux_verdicts":false}'; },
  'crux refresh: request fails': s => { s.script['crux refresh'] = new RangeError('crux boom'); },
  'crux refresh: long texts, no topic text': s => { s.session.transcript[0].content = 'q'.repeat(301); delete s.session.topic.text; s.session.transcript.unshift(...Array.from({ length: 4 }, (_, i) => ({ id: `g${i}`, type: 'system', speaker: 'system' })) as Json[]); },
  'reward: turn not validated': s => { delete s.session.turn_validations; },
  'reward: validated without a result': s => { s.session.turn_validations = { e3: {} }; },
  'reward: bare entries': s => { delete s.session.transcript[1].metadata; delete s.session.transcript[2].metadata; delete s.session.transcript[2].taxonomy_refs; delete s.session.crux_tracker; },
  'reward: added to earlier ones': s => { s.session.process_rewards = [{ entry_id: 'e0' }]; },
  'reward: only one earlier turn by the speaker': s => { s.session.transcript.splice(1, 1); },
  'ledger and commitments: none before': s => { delete s.session.unanswered_claims_ledger; },
};

describe('extractClaims characterization (t/3655)', () => {
  const recorder = getGlobalRecorder();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
    const stand = new FlightRecorder({ capacity: 50 });
    vi.spyOn(stand, 'record').mockImplementation(((e: Json) => { h.state.log.push(`RECORD ${h.show(e.error ? { ...e, error: { ...e.error, stack: typeof e.error.stack } } : e)}`); }) as never);
    setGlobalRecorder(stand);
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { h.state.log.push(`CONSOLE ${args.map(a => (typeof a === 'string' ? a : errorText(a))).join(' ')}`); });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setGlobalRecorder(recorder as never);
  });

  it('a turn that does everything', async () => { expect((await run(() => {})).join('\n')).toMatchSnapshot(); });

  it.each(Object.keys(cases))('%s', async name => {
    const base = await run(() => {});
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
    expect(difference(base, await run(cases[name]))).toMatchSnapshot();
  });
});
