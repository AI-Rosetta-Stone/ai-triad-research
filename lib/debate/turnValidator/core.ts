// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// ADR-007 file-size split of turnValidator.ts (t/1686).
// Full-turn validation: Stage-A structural rules, Stage-B neural judge, and the
// validateTurn orchestrator. Public surface: ValidateTurnParams, validateTurn.

import type {
  DebatePhase,
  DebateAudience,
  SpeakerId,
  TaxonomyRef,
  TranscriptEntry,
  TurnValidation,
  TurnValidationConfig,
  TurnValidationDimensions,
  TaxonomyClarificationHint,
} from '../types.js';
import type { PoverResponseMeta } from '../helpers.js';
import { parseJsonRobust, getMoveName, SUPPORT_MOVES } from '../helpers.js';
import { checkInterventionCompliance } from '../moderator.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import {
  resolveMoveName,
  isFillerRelevance,
  MOVE_CATALOG,
  MOVE_CATALOG_RAW,
  DISAGREEMENT_TYPES,
} from './moves.js';
import { computeHedgeDensity, getHedgeThreshold } from './repair.js';

// ── Validation entry point ───────────────────────────────

export interface ValidateTurnParams {
  statement: string;
  taxonomyRefs: TaxonomyRef[];
  meta: PoverResponseMeta;
  phase: DebatePhase;
  speaker: SpeakerId;
  round: number;
  /** Last up to 2 same-agent prior turns, newest last. */
  priorTurns: TranscriptEntry[];
  /** Up to 2 most-recent turns from any agent (newest last) — judge context. */
  recentTurns: TranscriptEntry[];
  knownNodeIds: ReadonlySet<string>;
  policyIds: ReadonlySet<string>;
  audience?: DebateAudience;
  config: Required<TurnValidationConfig>;
  callJudge: (prompt: string, label: string) => Promise<string>;
  /** Optional fallback judge caller using the debate's own model when the primary judge fails. */
  callJudgeFallback?: (prompt: string, label: string) => Promise<string>;
  /** Active moderator intervention that preceded this turn — triggers compliance checks. */
  pendingIntervention?: import('../types.js').ModeratorIntervention;
  /** When true, all citations in the draft have been verified against the citation bank.
   *  Tells the judge not to re-flag citation quality — the scrub already handled it. */
  citationBankValidated?: boolean;
  /** Summary of evidence that was available to the debater (from the evidence stage).
   *  Passed to the judge so it doesn't penalize missing evidence the debater never had. */
  evidenceContext?: string;
}

interface StageAResult {
  errorIssues: string[];
  warningIssues: string[];
  dimensions: TurnValidationDimensions;
}

type StageASink = {
  errors: string[];
  warnings: string[];
  schemaIssues: string[];
  groundingIssues: string[];
  advancementSignals: string[];
};

function addStageAIssue(sink: StageASink, message: string, kind: 'error' | 'warning', dimensions: ('schema' | 'grounding')[] = []): void {
  if (kind === 'error') sink.errors.push(message);
  else sink.warnings.push(message);
  if (dimensions.includes('schema')) sink.schemaIssues.push(message);
  if (dimensions.includes('grounding')) sink.groundingIssues.push(message);
}

function normalizeStageAMoves(p: ValidateTurnParams, sink: StageASink): void {
  if (!p.meta.move_types || p.meta.move_types.length === 0) {
    addStageAIssue(sink, 'move_types is missing or empty — declare at least one dialectical move.', 'error', ['schema']);
    return;
  }
  const resolved: typeof p.meta.move_types = [];
  const unmappable: string[] = [];
  for (const move of p.meta.move_types) {
    const rawName = getMoveName(move);
    const resolvedName = resolveMoveName(rawName);
    if (MOVE_CATALOG.has(resolvedName)) resolved.push(typeof move === 'string' ? resolvedName : { ...move, move: resolvedName });
    else unmappable.push(rawName);
  }
  if (unmappable.length > 0) addStageAIssue(sink, `Unknown move_types: ${unmappable.join(', ')}. Use ONLY the 10 canonical moves: ${MOVE_CATALOG_RAW.join(', ')}.`, 'error', ['schema']);
  p.meta.move_types = resolved.length > 0 ? resolved : p.meta.move_types;
}

function validateStageADisagreement(p: ValidateTurnParams, sink: StageASink): void {
  if (p.meta.disagreement_type && !DISAGREEMENT_TYPES.has(p.meta.disagreement_type)) {
    addStageAIssue(sink, `disagreement_type '${p.meta.disagreement_type}' is not one of EMPIRICAL | VALUES | DEFINITIONAL.`, 'error', ['schema']);
  }
}

function validateStageAKnownRefs(p: ValidateTurnParams, sink: StageASink): void {
  if (p.knownNodeIds.size === 0) return;
  const unknownRefs = p.taxonomyRefs.filter(ref => !p.knownNodeIds.has(ref.node_id));
  if (unknownRefs.length > 0) addStageAIssue(sink, `Unknown taxonomy node_id(s): ${unknownRefs.map(ref => ref.node_id).join(', ')}. Cite only nodes that exist in the loaded taxonomy.`, 'error', ['schema', 'grounding']);
}

function validateStageAPolicies(p: ValidateTurnParams, sink: StageASink): void {
  if (!p.meta.policy_refs || p.policyIds.size === 0) return;
  const policies = (p.meta.policy_refs as (string | { policy_id: string })[])
    .map(ref => typeof ref === 'string' ? ref : ref?.policy_id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const unknownPolicies = policies.filter(id => !p.policyIds.has(id));
  if (unknownPolicies.length > 0) addStageAIssue(sink, `Unknown policy_refs: ${unknownPolicies.join(', ')}.`, 'warning', ['grounding']);
}

function validateStageARelevance(p: ValidateTurnParams, sink: StageASink): void {
  const weakRefs = p.taxonomyRefs.filter(ref => (ref.relevance ?? '').trim().length < 40 || isFillerRelevance((ref.relevance ?? '').trim()));
  if (weakRefs.length > 0) addStageAIssue(sink, `taxonomy_refs with filler or too-short 'relevance' (≥40 chars, no stock openers): ${weakRefs.map(ref => ref.node_id).join(', ')}. Explain the mechanism by which the node supports or complicates your claim.`, 'warning', ['grounding']);
}

function validateStageAParagraphs(p: ValidateTurnParams, sink: StageASink): void {
  const paragraphs = p.statement.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean);
  if (paragraphs.length === 2 || paragraphs.length > 5) sink.warnings.push(`Statement has ${paragraphs.length} paragraphs — target 3–5 double-newline-separated blocks.`);
}

function validateStageANovelty(p: ValidateTurnParams, sink: StageASink): void {
  const priorNodeIds = new Set<string>();
  for (const turn of p.priorTurns) {
    for (const ref of turn.taxonomy_refs ?? []) priorNodeIds.add(ref.node_id);
  }
  const newRefs = p.taxonomyRefs.filter(ref => !priorNodeIds.has(ref.node_id));
  if (newRefs.length === 0 && priorNodeIds.size > 0) {
    sink.warnings.push('No new taxonomy_refs beyond your last two turns — introduce at least one node you have not cited recently.');
    if (p.phase !== 'confrontation') sink.advancementSignals.push('no_new_refs');
  } else if (newRefs.length > 0) sink.advancementSignals.push(`new_refs:${newRefs.length}`);
}

function validateStageAMoveRepetition(p: ValidateTurnParams, sink: StageASink): void {
  const lastMoves = p.priorTurns.length > 0
    ? ((p.priorTurns[p.priorTurns.length - 1].metadata as Record<string, unknown> | undefined)?.move_types as (string | import('../helpers.js').MoveAnnotation)[] | undefined)?.map(move => resolveMoveName(getMoveName(move)))
    : undefined;
  if (!lastMoves || lastMoves.length === 0 || !p.meta.move_types || p.meta.move_types.length === 0) return;
  const repeated = lastMoves.length === p.meta.move_types.length && lastMoves.every((move, index) => move === resolveMoveName(getMoveName(p.meta.move_types![index])));
  if (repeated) sink.warnings.push(`move_types repeat your previous turn exactly (${lastMoves.join(', ')}). Vary your dialectical move.`);
}

function validateStageAClaims(p: ValidateTurnParams, sink: StageASink): void {
  if (p.round < 3) return;
  const claims = p.meta.my_claims ?? [];
  const specific = claims.some(claim => /\d|[A-Z][a-z]+\s[A-Z][a-z]+|[A-Z]{2,}|within|by\s\d{4}|percent|%|per year|Act\b|Treaty\b|Directive\b|Section\s/.test(claim.claim));
  const target = p.round >= 4 ? sink.errors : sink.warnings;
  if (claims.length === 0) target.push('my_claims is empty — add at least one claim with a concrete number, percentage, named institution or person, or timeline (e.g. "94% of cases", "European Commission", "by 2028"). Use the source evidence facts if provided.');
  else if (!specific) target.push('my_claims are all abstract — each claim needs at least one of: a number/percentage, a named entity (institution, person, regulation), or a timeline/date. Use the source evidence provided in the prompt — cite the specific statistics and findings rather than paraphrasing vaguely.');
  else sink.advancementSignals.push('specific_claim');
}

function validateStageAHedges(p: ValidateTurnParams, sink: StageASink): void {
  const density = computeHedgeDensity(p.statement);
  const threshold = getHedgeThreshold(p.phase, p.audience);
  if (density <= threshold) return;
  const percent = (density * 100).toFixed(0);
  sink.warnings.push(`Hedge density ${percent}% exceeds ${(threshold * 100).toFixed(0)}% threshold — replace qualifiers (may, might, could, perhaps, potentially) with definitive assertions. Use specific actors, timelines, and numbers.`);
  sink.advancementSignals.push(`high_hedge_density:${percent}%`);
}

function validateStageAConstructive(p: ValidateTurnParams, sink: StageASink): void {
  if (p.phase === 'confrontation' || p.round < 4 || !p.meta.move_types || p.meta.move_types.length === 0) return;
  const hasConstructive = p.meta.move_types.map(move => resolveMoveName(getMoveName(move))).some(move => SUPPORT_MOVES.has(move));
  if (hasConstructive) return;
  const message = `No constructive move found — include at least one of: CONCEDE-AND-PIVOT, INTEGRATE, EXTEND, SPECIFY. Convergence requires engaging with opponents' strongest points, not just attacking.`;
  if (p.phase === 'concluding' || p.round >= 6) sink.errors.push(message);
  else sink.warnings.push(message);
  sink.advancementSignals.push('no_constructive_move');
}

function validateStageADuplication(p: ValidateTurnParams, sink: StageASink): void {
  if (p.statement.length < 400) return;
  const half = Math.floor(p.statement.length / 2);
  const first300 = p.statement.slice(0, 300).trim();
  const secondHalfIdx = p.statement.indexOf(first300, half - 150);
  if (secondHalfIdx > 0 && secondHalfIdx >= half - 150) addStageAIssue(sink, 'Statement contains verbatim repeated text — your response appears to duplicate itself. Write each paragraph once.', 'error', ['schema']);
}

function runStageA(p: ValidateTurnParams): StageAResult {
  const sink: StageASink = { errors: [], warnings: [], schemaIssues: [], groundingIssues: [], advancementSignals: [] };

  normalizeStageAMoves(p, sink);
  validateStageADisagreement(p, sink);

  validateStageAKnownRefs(p, sink);
  validateStageAPolicies(p, sink);
  validateStageARelevance(p, sink);

  validateStageAParagraphs(p, sink);
  validateStageANovelty(p, sink);
  validateStageAMoveRepetition(p, sink);

  validateStageAClaims(p, sink);
  validateStageAHedges(p, sink);
  validateStageAConstructive(p, sink);

  validateStageADuplication(p, sink);
  return {
    errorIssues: sink.errors,
    warningIssues: sink.warnings,
    dimensions: {
      schema: { pass: sink.schemaIssues.length === 0, issues: sink.schemaIssues },
      grounding: { pass: sink.groundingIssues.length === 0, issues: sink.groundingIssues },
      advancement: { pass: !sink.advancementSignals.includes('no_new_refs'), signals: sink.advancementSignals },
      clarifies: { pass: false, signals: [] },
    },
  };
}

// ── Stage B judge ────────────────────────────────────────

function buildJudgePrompt(p: ValidateTurnParams): string {
  const window = p.recentTurns.slice(-2).map(t => {
    const content = typeof t.content === 'string' ? t.content : JSON.stringify(t.content);
    return `[${t.speaker}] ${content.slice(0, 800)}`;
  }).join('\n\n');

  const turnJson = JSON.stringify({
    statement: p.statement.slice(0, 6000),
    taxonomy_refs: p.taxonomyRefs,
    move_types: p.meta.move_types ?? [],
    disagreement_type: p.meta.disagreement_type ?? null,
    my_claims: p.meta.my_claims ?? [],
  }, null, 2);

  // Include the evidence that was available to the debater (if any)
  const evidenceBlock = p.evidenceContext
    ? `\nEvidence available to this debater (from source corpus):
${p.evidenceContext}
`
    : '';

  return `You are a debate-progress referee. You do NOT take sides. You judge ONE turn against the last two turns of the same debate.

Phase: ${p.phase}
Agent: ${p.speaker}
Round: ${p.round}

Previous turns (last 2, any agent):
${window || '(no prior turns)'}
${evidenceBlock}
Current turn (JSON):
${turnJson}

Decide:
1. ADVANCES — does this turn do something the previous turns did not? (distinguish, concede-and-pivot, falsifiable prediction, narrowed crux, new steelman)
2. CLARIFIES_TAXONOMY — does it imply a taxonomy edit? Choose zero or more of:
   narrow <node_id> | broaden <node_id> | split <node_id> | merge <node_ids> | qualify <node_id> | retire <node_id> | new_node <label>
   Only mark a hint when the turn contains evidence for it — never speculative.
3. WEAKNESSES — list at most 3, each ≤15 words. Each names a concrete fix the debater could apply on retry.
   IMPORTANT: Only flag missing evidence if the evidence WAS available above and the debater failed to use it. Do NOT flag the absence of evidence that was never in the debater's evidence block — that is a corpus limitation, not a debater failure.
4. QUALITY_SCORE — rate overall turn quality 0.0 to 1.0 using this rubric:
   1.0: Exceptional — specific evidence, falsifiable claims, engages opponent's strongest point, no logical gaps
   0.8: Strong — substantive argument with minor gaps (missing evidence for one claim, or one unaddressed counterpoint)
   0.6: Adequate — makes progress but has 2+ identifiable weaknesses (vague claims, ungrounded assertions, ignored objections)
   0.4: Weak — mostly abstract, recycles prior arguments, or talks past opponents
   0.2: Poor — fails to engage the debate substance meaningfully

   CRITICAL CALIBRATION RULES:
   - 0 weaknesses → score ≥ 0.8
   - 1 weakness → score 0.65-0.80
   - 2 weaknesses → score 0.50-0.65
   - 3 weaknesses → score 0.40-0.55
   - Any weakness containing "lacks evidence", "no data", "unsubstantiated", or "missing citation" → subtract 0.10 from what you would otherwise give
   - A score of 1.0 with any weaknesses is contradictory and MUST NOT occur${p.citationBankValidated ? `

   CITATION NOTE: All citations in this statement have been verified against the source evidence bank. Do NOT flag citation quality, fabricated references, or unverifiable sources — these have already been validated. Focus your weaknesses on argument quality, engagement, and logical structure instead.` : ''}

5. RECOMMEND — based on your quality_score:
   "pass": quality_score ≥ 0.7 and no critical weaknesses
   "accept_with_flag": quality_score 0.5-0.7, or has weaknesses worth noting but acceptable
   "retry": quality_score < 0.5, or a single critical flaw that the debater could fix (missing evidence, unaddressed direct challenge, factual error)

Return ONLY JSON in this shape (no prose, no code fences):
{
  "advances": true|false,
  "advancement_reason": "...",
  "clarifies_taxonomy": [ { "action": "narrow|broaden|split|merge|qualify|retire|new_node", "node_id": "...", "node_ids": ["..."], "label": "...", "evidence_claim_id": "...", "rationale": "..." } ],
  "weaknesses": ["..."],
  "quality_score": 0.8,
  "recommend": "pass" | "retry" | "accept_with_flag"
}`;
}

interface JudgeVerdict {
  advances: boolean;
  advancement_reason: string;
  clarifies_taxonomy: TaxonomyClarificationHint[];
  weaknesses: string[];
  quality_score: number;
  recommend: 'pass' | 'retry' | 'accept_with_flag';
}

function parseTaxonomyHints(parsed: Record<string, unknown>): TaxonomyClarificationHint[] {
  const hintsRaw = Array.isArray(parsed.clarifies_taxonomy) ? parsed.clarifies_taxonomy : [];
  return hintsRaw
    .map(hint => hint as Record<string, unknown>)
    .filter(hint => typeof hint.action === 'string')
    .map(hint => ({
      action: hint.action as TaxonomyClarificationHint['action'],
      node_id: typeof hint.node_id === 'string' ? hint.node_id : undefined,
      node_ids: Array.isArray(hint.node_ids) ? hint.node_ids as string[] : undefined,
      label: typeof hint.label === 'string' ? hint.label : undefined,
      evidence_claim_id: typeof hint.evidence_claim_id === 'string' ? hint.evidence_claim_id : undefined,
      rationale: typeof hint.rationale === 'string' ? hint.rationale : '',
    }));
}

function parseJudgeResult(parsed: Record<string, unknown>): JudgeVerdict {
  const rawRecommend = typeof parsed.recommend === 'string' ? parsed.recommend : 'pass';
  const recommend = rawRecommend === 'retry' || rawRecommend === 'accept_with_flag' ? rawRecommend : 'pass';
  return {
    advances: parsed.advances !== false,
    advancement_reason: typeof parsed.advancement_reason === 'string' ? parsed.advancement_reason : '',
    clarifies_taxonomy: parseTaxonomyHints(parsed),
    weaknesses: Array.isArray(parsed.weaknesses) ? (parsed.weaknesses as unknown[]).filter(weakness => typeof weakness === 'string').map(weakness => weakness as string) : [],
    quality_score: typeof parsed.quality_score === 'number' ? Math.max(0, Math.min(1, parsed.quality_score)) : 0.5,
    recommend,
  };
}

function reconcileJudgeRecommendation(result: JudgeVerdict): void {
  if (result.quality_score < 0.5 && result.recommend === 'pass') result.recommend = 'retry';
  else if (result.quality_score < 0.7 && result.recommend === 'pass') result.recommend = 'accept_with_flag';
}

function calibrateJudgeVerdict(result: JudgeVerdict): JudgeVerdict {
  const weaknessCount = result.weaknesses.length;
  const caps = [0.90, 0.80, 0.65, 0.55];
  const cap = weaknessCount >= caps.length ? 0.45 : caps[weaknessCount];
  if (result.quality_score > cap) result.quality_score = cap;
  const hasEvidenceGap = result.weaknesses.some(weakness => /lacks? evidence|no data|unsubstantiated|missing citation/i.test(weakness));
  if (hasEvidenceGap) result.quality_score = Math.max(0.1, result.quality_score - 0.10);
  if (result.advances && result.advancement_reason.length >= 120 && result.quality_score < 0.60) result.quality_score = 0.60;
  reconcileJudgeRecommendation(result);
  return result;
}

function parseJudgeVerdict(raw: string): JudgeVerdict {
  const fallback: JudgeVerdict = {
    advances: false,
    advancement_reason: 'judge_parse_failure',
    clarifies_taxonomy: [],
    weaknesses: [],
    quality_score: 0.6, // above retry threshold — judge failure shouldn't penalize the turn
    recommend: 'accept_with_flag',
  };
  try {
    return calibrateJudgeVerdict(parseJudgeResult(parseJsonRobust(raw) as Record<string, unknown>));
  } catch {
    return fallback;
  }
}

// ── Judge failure classifier ────────────────────────────

function classifyJudgeFailureReason(err: unknown): string {
  const msg = String(err);
  if (/quota|rate.?limit|429/i.test(msg)) return 'quota_exhausted';
  if (/unavailable|overload|503/i.test(msg)) return 'model_unavailable';
  if (/network|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg)) return 'network_error';
  return 'unknown';
}

// ── Orchestrator ─────────────────────────────────────────

function applyInterventionCompliance(p: ValidateTurnParams, stageA: StageAResult): void {
  if (!p.pendingIntervention) return;
  const compliance = checkInterventionCompliance(p.pendingIntervention.move, (p.meta as Record<string, unknown>) ?? {});
  if (!compliance.compliant && compliance.repair_hint) {
    stageA.errorIssues.push(compliance.repair_hint);
    stageA.dimensions.schema.issues.push(compliance.repair_hint);
    stageA.dimensions.schema.pass = false;
  }
}

function shouldRunJudge(p: ValidateTurnParams, hasStageAError: boolean): boolean {
  const phaseRate = (p.config.sampleRate as Record<string, number | undefined>)[p.phase] ?? 1;
  const sampled = phaseRate >= 1 || Math.random() < phaseRate;
  return !p.config.deterministicOnly && !hasStageAError && sampled;
}

interface JudgeRunResult {
  judge: JudgeVerdict | null;
  judgeUsed: boolean;
  judgeAttempted: boolean;
  judgeModel?: string;
}

async function runJudge(p: ValidateTurnParams, shouldRun: boolean): Promise<JudgeRunResult> {
  if (!shouldRun) return { judge: null, judgeUsed: false, judgeAttempted: false };
  const prompt = buildJudgePrompt(p);
  const label = `turn-validator judge (${p.speaker} r${p.round})`;
  try {
    const judge = parseJudgeVerdict(await p.callJudge(prompt, label));
    return { judge, judgeUsed: true, judgeAttempted: true, judgeModel: p.config.judgeModel };
  } catch (primaryErr) {
    if (!p.callJudgeFallback) {
      getGlobalRecorder()?.record({ type: 'judge.skipped', component: 'turn-validator', level: 'warn', message: 'Judge abandoned — primary failed, no fallback', data: { reason: classifyJudgeFailureReason(primaryErr), model: p.config.judgeModel, speaker: p.speaker, round: p.round, phase: p.phase } });
      return { judge: null, judgeUsed: false, judgeAttempted: true };
    }
    try {
      const judge = parseJudgeVerdict(await p.callJudgeFallback(prompt, `${label} [fallback]`));
      return { judge, judgeUsed: true, judgeAttempted: true, judgeModel: 'fallback' };
    } catch (fallbackErr) {
      getGlobalRecorder()?.record({ type: 'judge.skipped', component: 'turn-validator', level: 'warn', message: 'Judge abandoned — primary and fallback both failed', data: { reason: classifyJudgeFailureReason(fallbackErr), model: p.config.judgeModel, speaker: p.speaker, round: p.round, phase: p.phase } });
      return { judge: null, judgeUsed: false, judgeAttempted: true };
    }
  }
}

function composeValidationDimensions(stageA: StageAResult, judgeRun: JudgeRunResult): TurnValidationDimensions {
  const { judge, judgeAttempted } = judgeRun;
  return {
    schema: stageA.dimensions.schema,
    grounding: stageA.dimensions.grounding,
    advancement: {
      pass: stageA.dimensions.advancement.pass && (judge ? judge.advances : !judgeAttempted),
      signals: [
        ...stageA.dimensions.advancement.signals,
        ...(judge && judge.advances ? ['judge_advances'] : []),
        ...(judge?.advancement_reason ? [judge.advancement_reason] : []),
      ],
    },
    clarifies: {
      pass: true,
      signals: (judge?.clarifies_taxonomy ?? []).map(hint => `${hint.action}${hint.node_id ? `:${hint.node_id}` : ''}`),
    },
  };
}

function computeStageAScore(dims: TurnValidationDimensions): number {
  return 0.4 * (dims.schema.pass ? 1 : 0) + 0.3 * (dims.grounding.pass ? 1 : 0) +
    0.2 * (dims.advancement.pass ? 1 : 0) + 0.1 * (dims.clarifies.pass ? 1 : 0);
}

function validationRetryTrigger(
  hasStageAError: boolean,
  judgeRetry: boolean,
  judgeQualityLow: boolean,
  scoreBelowThreshold: boolean,
): TurnValidation['retry_trigger'] {
  if (hasStageAError) return 'stageA_error';
  if (judgeRetry) return 'judge_retry';
  if (judgeQualityLow) return 'judge_quality_low';
  return scoreBelowThreshold ? 'score_below_threshold' : 'none';
}

function needsValidationRetry(hasStageAError: boolean, judgeRetry: boolean, judgeQualityLow: boolean, scoreBelowThreshold: boolean): boolean {
  return hasStageAError || judgeRetry || judgeQualityLow || scoreBelowThreshold;
}

function determineValidationOutcome(
  p: ValidateTurnParams,
  hasStageAError: boolean,
  judge: JudgeVerdict | null,
  processReward: number,
) {
  const judgeQualityLow = judge != null && judge.quality_score < 0.55;
  const scoreBelowThreshold = processReward < p.config.scoreThreshold;
  const judgeRetry = judge?.recommend === 'retry';
  const needsRetry = needsValidationRetry(hasStageAError, judgeRetry, judgeQualityLow, scoreBelowThreshold);
  let outcome: TurnValidation['outcome'] = 'pass';
  if (needsRetry && p.config.maxRetries > 0) outcome = 'retry';
  else if (needsRetry || judge?.recommend === 'accept_with_flag') outcome = 'accept_with_flag';
  const retryTrigger = validationRetryTrigger(hasStageAError, judgeRetry, judgeQualityLow, scoreBelowThreshold);
  return { outcome, retryTrigger };
}

interface ValidationResultContext {
  p: ValidateTurnParams;
  dims: TurnValidationDimensions;
  judgeRun: JudgeRunResult;
  repairHints: string[];
  stageAScore: number;
  processReward: number;
  outcome: TurnValidation['outcome'];
  retryTrigger: TurnValidation['retry_trigger'];
}

function recordValidationOutcome(context: ValidationResultContext): void {
  const { p, judgeRun, processReward, stageAScore, outcome, retryTrigger } = context;
  const { judge } = judgeRun;
  getGlobalRecorder()?.record({
    type: 'turn.validate.outcome', component: 'turn-pipeline', level: 'info',
    message: `Validation outcome: ${outcome} (trigger=${retryTrigger}, score=${processReward.toFixed(3)}, threshold=${p.config.scoreThreshold})`,
    data: {
      outcome, retry_trigger: retryTrigger, process_reward: processReward,
      stageA_score: stageAScore,
      judge_quality_score: judge?.quality_score,
      judge_recommend: judge?.recommend,
      score_threshold: p.config.scoreThreshold,
      max_retries: p.config.maxRetries,
      hint_count: context.repairHints.length,
    },
  });
}

function buildValidationResult(context: ValidationResultContext): TurnValidation {
  const { p, dims, judgeRun, repairHints, stageAScore, processReward, outcome, retryTrigger } = context;
  const { judge, judgeUsed, judgeModel } = judgeRun;
  return {
    outcome,
    process_reward: processReward,
    dimensions: dims,
    repairHints,
    clarifies_taxonomy: judge?.clarifies_taxonomy ?? [],
    judge_used: judgeUsed,
    judge_model: judgeUsed ? judgeModel : undefined,
    retry_trigger: retryTrigger,
    stageA_score: stageAScore,
    judge_quality_score: judge?.quality_score,
    judge_recommend: judge?.recommend,
    score_threshold: p.config.scoreThreshold,
  };
}

export async function validateTurn(p: ValidateTurnParams): Promise<TurnValidation> {
  if (!p.config.enabled) {
    return zeroValidation('skipped', 1);
  }

  const stageA = runStageA(p);

  applyInterventionCompliance(p, stageA);

  const hasStageAError = stageA.errorIssues.length > 0;

  const judgeRun = await runJudge(p, shouldRunJudge(p, hasStageAError));
  const { judge } = judgeRun;

  const dims = composeValidationDimensions(stageA, judgeRun);

  // Repair hints — errors first, then warnings, then judge weaknesses.
  const repairHints = [
    ...stageA.errorIssues,
    ...stageA.warningIssues,
    ...(judge?.weaknesses ?? []),
  ];

  // Process reward: 40% Stage A structural dimensions + 60% judge quality score.
  // When no judge ran (deterministic-only or out-of-sample), quality defaults to 0.7
  // so deterministic-pass turns get 0.78, not a perfect 1.0.
  // The 40/60 split lets the calibration-enforced judge score actually differentiate
  // turns rather than being dominated by binary Stage A pass/fail.
  const stageAScore = computeStageAScore(dims);
  const judgeQuality = judge?.quality_score ?? 0.7;
  const process_reward = 0.4 * stageAScore + 0.6 * judgeQuality;

  // Outcome — retry triggers (in priority order):
  // 1. Stage A structural error
  // 2. Judge explicitly recommends retry
  // 3. Judge quality_score below threshold (substantive weaknesses warrant retry)
  // 4. Orchestration score below scoreThreshold (composite quality gate)
  const { outcome, retryTrigger: retry_trigger } = determineValidationOutcome(p, hasStageAError, judge, process_reward);

  const context: ValidationResultContext = {
    p, dims, judgeRun, repairHints, stageAScore, processReward: process_reward, outcome, retryTrigger: retry_trigger,
  };
  recordValidationOutcome(context);
  return buildValidationResult(context);
}

function zeroValidation(outcome: TurnValidation['outcome'], process_reward: number): TurnValidation {
  return {
    outcome,
    process_reward,
    dimensions: {
      schema:      { pass: true, issues: [] },
      grounding:   { pass: true, issues: [] },
      advancement: { pass: true, signals: [] },
      clarifies:   { pass: false, signals: [] },
    },
    repairHints: [],
    clarifies_taxonomy: [],
    judge_used: false,
  };
}
