// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// ADR-007 file-size split of turnValidator.ts (t/1686).
// Per-stage validation (draft / cite / plan), boundary-concession detection,
// hint-key classification, and the associated result types.

import type {
  DebatePhase,
  DebateAudience,
  SpeakerId,
  TaxonomyRef,
  TranscriptEntry,
  PovInfo,
} from '../types.js';
import type { PoverResponseMeta, MoveAnnotation } from '../helpers.js';
import { getMoveName, SUPPORT_MOVES } from '../helpers.js';
import { checkInterventionCompliance } from '../moderator.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { POVER_INFO } from '../types.js';
import {
  resolveMoveName,
  isFillerRelevance,
  MOVE_CATALOG,
  MOVE_CATALOG_RAW,
  DISAGREEMENT_TYPES,
} from './moves.js';
import { computeHedgeDensity, getHedgeThreshold } from './repair.js';
import type { DirectiveComplianceResult } from './directiveCompliance.js';
import { checkDirectiveContentCompliance } from './directiveCompliance.js';

// ── Per-stage validation ────────────────────────────────────
// Split validation into draft-specific and cite-specific checks.
// Each returns a lightweight result that can trigger a stage-scoped retry.

export interface StageValidationDetail {
  rule: string;
  pass: boolean;
  value?: string;
  flagged_claims?: string[];
}

export interface StageValidationResult {
  pass: boolean;
  repairHints: string[];
  /** Error-only hints (excludes warnings). Use for retry decisions — only errors warrant a retry. */
  errorHints: string[];
  /** Per-rule check details for diagnostics display. */
  details?: StageValidationDetail[];
  /** Dimension that failed (for diagnostics). */
  failedDimension?: 'schema' | 'grounding' | 'plan' | 'directive';
  /** Directive compliance details — present when a moderator directive exists. */
  directive_compliance?: DirectiveComplianceResult;
}

// ── Hardcoded boundary concession detection ─────────────────
// AC #3/4: detect when a CONCEDE move targets a hardcoded boundary

export interface BoundaryConcessionResult {
  hasConcession: boolean;
  boundaryType: 'hardcoded' | 'softcoded' | 'none';
  matchedBoundary?: string;
  moveDetail?: string;
  hasEvidence?: boolean;
}

const BOUNDARY_STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
  'should', 'may', 'might', 'can', 'shall', 'to', 'of', 'in', 'for',
  'on', 'with', 'at', 'by', 'from', 'as', 'into', 'about', 'between',
  'through', 'and', 'but', 'or', 'nor', 'not', 'so', 'that', 'this',
  'these', 'those', 'their', 'there', 'than', 'then', 'both', 'either',
  'any', 'all', 'each', 'every', 'some', 'such', 'very', 'just',
]);

function extractContentWords(text: string): Set<string> {
  return new Set(
    text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
      .filter(w => w.length > 3 && !BOUNDARY_STOP_WORDS.has(w)),
  );
}

function boundaryOverlap(detail: string, boundary: string): number {
  const detailWords = extractContentWords(detail);
  const boundaryWords = extractContentWords(boundary);
  if (boundaryWords.size === 0) return 0;
  const matched = [...boundaryWords].filter(w => detailWords.has(w)).length;
  return matched / boundaryWords.size;
}

const EVIDENCE_PATTERN = /\bevidence\b|\bdata\b|\bstud(?:y|ies)\b|\bresearch\b|\b\d{4}\b|\bfinding/i;

function findMatchingBoundary(text: string, boundaries: string[]): string | undefined {
  return boundaries.find(boundary => boundaryOverlap(text, boundary) >= 0.3);
}

export function checkBoundaryConcession(
  speaker: SpeakerId,
  moveTypes: (string | MoveAnnotation)[],
  statement: string,
  /** Resolved soul for this speaker (t/3988). */
  soul: PovInfo,
): BoundaryConcessionResult {
  const info = soul;
  if (!info?.boundaries) return { hasConcession: false, boundaryType: 'none' };

  const concedeMoves = moveTypes
    .filter(m => resolveMoveName(getMoveName(m)).includes('CONCEDE'))
    .filter((m): m is MoveAnnotation => typeof m === 'object' && 'detail' in m);

  if (concedeMoves.length === 0) return { hasConcession: false, boundaryType: 'none' };

  for (const move of concedeMoves) {
    const detail = move.detail ?? '';
    const target = move.target ?? '';
    const textToCheck = `${detail} ${target}`;

    const hardcoded = findMatchingBoundary(textToCheck, info.boundaries.hardcoded);
    if (hardcoded) {
      return { hasConcession: true, boundaryType: 'hardcoded', matchedBoundary: hardcoded, moveDetail: detail };
    }
    const softcoded = findMatchingBoundary(textToCheck, info.boundaries.softcoded);
    if (softcoded) {
      return {
        hasConcession: true,
        boundaryType: 'softcoded',
        matchedBoundary: softcoded,
        moveDetail: detail,
        hasEvidence: EVIDENCE_PATTERN.test(detail) || EVIDENCE_PATTERN.test(statement),
      };
    }
  }

  return { hasConcession: false, boundaryType: 'none' };
}

// ── Hint key classification ─────────────────────────────────
// Maps free-text repair hints to stable slugs for streak tracking.

const HINT_KEY_PATTERNS: [RegExp, string][] = [
  [/my_claims.*(empty|abstract)|claim specificity/i, 'claim_specificity'],
  [/hedge density/i, 'hedge_density'],
  [/move_types repeat/i, 'move_repetition'],
  [/constructive move|CONCEDE-AND-PIVOT.*INTEGRATE.*EXTEND/i, 'constructive_move'],
  [/paragraph/i, 'paragraph_count'],
  [/duplication|duplicat/i, 'duplication'],
  [/Unknown move_types/i, 'unknown_move'],
  [/disagreement_type/i, 'disagreement_type'],
  [/intervention compliance/i, 'intervention_compliance'],
  [/directive content/i, 'directive_compliance'],
  [/hardcoded boundary concession/i, 'hardcoded_boundary_concession'],
  [/softcoded.*evidence/i, 'softcoded_evidence_missing'],
];

/** Classify a repair hint string into a stable slug for streak tracking. */
export function classifyHintKey(hint: string): string {
  for (const [re, key] of HINT_KEY_PATTERNS) {
    if (re.test(hint)) return key;
  }
  return 'other';
}

/**
 * Validate the draft stage output. Checks statement content, moves, claims,
 * intervention compliance, and structural rules (Rules 1,2,6,8,9,10,11,12).
 */
function validateMoveTypes(p: DraftStageInput, sink: ValidationSink): void {
  const moves = p.meta.move_types;
  if (!moves || moves.length === 0) return;
  let pass = true;
  for (const move of moves) {
    const name = getMoveName(move);
    if (!resolveMoveName(name)) {
      sink.errors.push(`Unknown move_types: "${name}". Use ONLY: ${MOVE_CATALOG_RAW.join(', ')}.`);
      pass = false;
    }
  }
  sink.details.push({ rule: 'move_types valid', pass, value: moves.map(move => getMoveName(move)).join(', ') });
}

function validateDisagreementType(p: DraftStageInput, sink: ValidationSink): void {
  if (!p.meta.disagreement_type) return;
  const pass = DISAGREEMENT_TYPES.has(p.meta.disagreement_type.toUpperCase());
  if (!pass) sink.errors.push(`Unknown disagreement_type "${p.meta.disagreement_type}". Use: EMPIRICAL, VALUES, or DEFINITIONAL.`);
  sink.details.push({ rule: 'disagreement_type valid', pass, value: p.meta.disagreement_type });
}

function validateParagraphCount(statement: string, sink: ValidationSink): void {
  const paragraphs = statement.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean);
  const pass = paragraphs.length >= 3 && paragraphs.length <= 5;
  sink.details.push({ rule: 'paragraph count 3–5', pass, value: `${paragraphs.length}` });
  if (paragraphs.length === 2 || paragraphs.length > 5) sink.warnings.push(`Statement has ${paragraphs.length} paragraphs — target 3–5.`);
}

function validateMoveRepetition(p: DraftStageInput, sink: ValidationSink): void {
  if (!p.meta.move_types || p.meta.move_types.length === 0 || p.priorTurns.length === 0) return;
  const lastMeta = p.priorTurns[p.priorTurns.length - 1]?.metadata as Record<string, unknown> | undefined;
  const lastMoveTypes = lastMeta?.move_types as (string | MoveAnnotation)[] | undefined;
  if (!lastMoveTypes || lastMoveTypes.length === 0) return;
  const lastMoves = lastMoveTypes.map(move => resolveMoveName(getMoveName(move))).filter(Boolean);
  const currentMoves = p.meta.move_types.map(move => resolveMoveName(getMoveName(move))).filter(Boolean);
  const repeated = lastMoves.length === currentMoves.length && lastMoves.every((move, index) => move === currentMoves[index]);
  sink.details.push({ rule: 'move not repeated', pass: !repeated, value: currentMoves.join(', ') });
  if (repeated) sink.warnings.push(`move_types repeat your previous turn exactly (${lastMoves.join(', ')}). Vary your dialectical move.`);
}

function addClaimSpecificityDetail(p: DraftStageInput, claims: NonNullable<DraftStageInput['meta']['my_claims']>, specific: boolean, sink: ValidationSink): void {
  const pass = claims.length > 0 && specific;
  const warn = claims.length > 0 && !specific && p.round < 4;
  const abstractClaims = specific ? [] : claims.map(claim => claim.claim);
  sink.details.push({ rule: 'claim specificity', pass: pass || warn, value: `${claims.length} claims${specific ? ', has specifics' : ', abstract only'}${warn ? ' (warn)' : ''}`, flagged_claims: abstractClaims.length > 0 ? abstractClaims : undefined });
}

function validateClaimSpecificity(p: DraftStageInput, sink: ValidationSink): void {
  if (p.round < 3) return;
  const claims = p.meta.my_claims ?? [];
  const specific = claims.some(claim => /\d|[A-Z][a-z]+\s[A-Z][a-z]+|[A-Z]{2,}|within|by\s\d{4}|percent|%|per year|Act\b|Treaty\b|Directive\b|Section\s/.test(claim.claim));
  addClaimSpecificityDetail(p, claims, specific, sink);
  if (claims.length === 0) sink.errors.push('my_claims is empty — add at least one claim with a concrete number, percentage, named institution or person, or timeline. Use the source evidence facts if provided.');
  else if (!specific && p.round >= 4) sink.errors.push('my_claims are all abstract — each claim needs at least one of: a number/percentage, a named entity (institution, person, regulation), or a timeline/date. Use the source evidence provided — cite specific statistics and findings.');
  else if (!specific) sink.warnings.push('my_claims are all abstract — include a number, named entity, or timeline. Use the source evidence if provided.');
}

function validateHedges(p: DraftStageInput, sink: ValidationSink): void {
  const density = computeHedgeDensity(p.statement);
  const threshold = getHedgeThreshold(p.phase, p.audience);
  const pass = density <= threshold;
  sink.details.push({ rule: `hedge density ≤${(threshold * 100).toFixed(0)}%`, pass, value: `${(density * 100).toFixed(1)}%` });
  if (!pass) sink.warnings.push(`Hedge density ${(density * 100).toFixed(0)}% exceeds ${(threshold * 100).toFixed(0)}% threshold.`);
}

function validateConstructiveMove(p: DraftStageInput, sink: ValidationSink): void {
  if (p.phase === 'confrontation' || p.round < 4 || !p.meta.move_types || p.meta.move_types.length === 0) return;
  const resolved = p.meta.move_types.map(move => resolveMoveName(getMoveName(move)));
  const pass = resolved.some(move => move && SUPPORT_MOVES.has(move));
  sink.details.push({ rule: 'constructive move present', pass, value: resolved.filter(Boolean).join(', ') });
  if (pass) return;
  const message = 'No constructive move found — include at least one of: CONCEDE-AND-PIVOT, INTEGRATE, EXTEND, SPECIFY.';
  if (p.phase === 'concluding' || p.round >= 6) sink.errors.push(message);
  else sink.warnings.push(message);
}

function validateDuplication(statement: string, sink: ValidationSink): void {
  let pass = true;
  if (statement.length >= 400) {
    const half = Math.floor(statement.length / 2);
    const first300 = statement.slice(0, 300).trim();
    const secondHalfIdx = statement.indexOf(first300, half - 150);
    if (secondHalfIdx > 0 && secondHalfIdx >= half - 150) {
      sink.errors.push('Statement contains verbatim repeated text — your response appears to duplicate itself.');
      pass = false;
    }
  }
  sink.details.push({ rule: 'no duplication', pass, value: `${statement.length} chars` });
}

function validateIntervention(p: DraftStageInput, sink: ValidationSink): void {
  if (!p.pendingIntervention) return;
  const compliance = checkInterventionCompliance(p.pendingIntervention.move, (p.meta as Record<string, unknown>) ?? {});
  sink.details.push({ rule: 'intervention compliance', pass: compliance.compliant, value: p.pendingIntervention.move });
  if (!compliance.compliant && compliance.repair_hint) sink.errors.push(compliance.repair_hint);
}

function validateDirective(p: DraftStageInput, sink: ValidationSink): DirectiveComplianceResult | undefined {
  if (!p.pendingIntervention) return undefined;
  const result = checkDirectiveContentCompliance(p.statement, p.pendingIntervention);
  sink.details.push({ rule: 'directive content compliance', pass: result.compliant, value: `${result.matched_terms}/${result.directive_terms.length} terms` });
  if (!result.compliant) sink.errors.push(result.repair_hint);
  return result;
}

function validateBoundaryConcessions(p: DraftStageInput, sink: ValidationSink): void {
  if (!p.speaker || !p.meta.move_types || p.meta.move_types.length === 0) return;
  const result = checkBoundaryConcession(p.speaker, p.meta.move_types, p.statement, p.soul);
  if (result.boundaryType === 'hardcoded') {
    sink.warnings.push(`Hardcoded boundary concession detected — you conceded a position that is identity-defining and non-negotiable: "${result.matchedBoundary}". Retract this concession in your next turn and reaffirm your hardcoded position.`);
    sink.details.push({ rule: 'no hardcoded boundary concession', pass: false, value: result.matchedBoundary ?? '' });
  } else if (result.boundaryType === 'softcoded') {
    const pass = Boolean(result.hasEvidence);
    if (!pass) sink.warnings.push('Softcoded boundary concession without evidence — you updated a default position but did not cite the evidence that moved you. Name the specific evidence per the "name the evidence that moved you" instruction.');
    sink.details.push({ rule: 'softcoded concession cites evidence', pass, value: result.matchedBoundary ?? '' });
  }
}

function filterSuppressedHints(p: DraftStageInput, sink: ValidationSink) {
  const isSuppressed = (hint: string) => p.suppressedHints?.has(classifyHintKey(hint)) ?? false;
  const activeErrors = sink.errors.filter(hint => !isSuppressed(hint));
  const activeWarnings = sink.warnings.filter(hint => !isSuppressed(hint));
  const suppressedCount = sink.errors.length - activeErrors.length + sink.warnings.length - activeWarnings.length;
  if (suppressedCount > 0) {
    getGlobalRecorder()?.record({
      type: 'turn.hint-filtered', component: 'turn-validator', level: 'info',
      message: `${suppressedCount} hint(s) suppressed due to repeated failures`,
      data: { suppressed_keys: [...(p.suppressedHints ?? [])], original_errors: sink.errors.length, original_warnings: sink.warnings.length },
    });
  }
  return { activeErrors, activeWarnings };
}

function finalizeDraftValidation(p: DraftStageInput, sink: ValidationSink, directive?: DirectiveComplianceResult): StageValidationResult {
  const { activeErrors, activeWarnings } = filterSuppressedHints(p, sink);
  const result: StageValidationResult = {
    pass: activeErrors.length === 0,
    repairHints: [...activeErrors, ...activeWarnings],
    errorHints: activeErrors,
    details: sink.details,
    failedDimension: activeErrors.length > 0 ? (directive && !directive.compliant ? 'directive' : 'schema') : undefined,
    directive_compliance: directive,
  };
  getGlobalRecorder()?.record({
    type: result.pass ? 'turn.validate' : 'turn.stage.validation.fail',
    component: 'turn-validator', level: result.pass ? 'info' : 'warn',
    message: `draft validation ${result.pass ? 'passed' : 'failed'}: ${sink.errors.length} error(s), ${sink.warnings.length} warning(s)`,
    data: { stage: 'draft', pass: result.pass, error_count: sink.errors.length, warning_count: sink.warnings.length, failed_dimension: result.failedDimension },
  });
  return result;
}

type DraftStageInput = {
  statement: string;
  meta: PoverResponseMeta;
  phase: DebatePhase;
  round: number;
  priorTurns: readonly TranscriptEntry[];
  audience?: DebateAudience;
  pendingIntervention?: import('../types.js').ModeratorIntervention;
  /** Hint keys suppressed due to repeated failures — skip from errors/warnings. */
  suppressedHints?: ReadonlySet<string>;
  speaker?: SpeakerId;
  /** Resolved soul for this speaker (t/3988). */
  soul: PovInfo;
};

type ValidationSink = { errors: string[]; warnings: string[]; details: StageValidationDetail[] };

export function validateDraftStage(p: DraftStageInput): StageValidationResult {
  const sink: ValidationSink = { errors: [], warnings: [], details: [] };

  validateMoveTypes(p, sink);
  validateDisagreementType(p, sink);

  validateParagraphCount(p.statement, sink);
  validateMoveRepetition(p, sink);

  validateClaimSpecificity(p, sink);
  validateHedges(p, sink);
  validateConstructiveMove(p, sink);

  validateDuplication(p.statement, sink);
  validateIntervention(p, sink);
  const directiveResult = validateDirective(p, sink);
  validateBoundaryConcessions(p, sink);

  return finalizeDraftValidation(p, sink, directiveResult);
}

/**
 * Validate the cite stage output. Checks taxonomy_refs quality, node_id validity,
 * policy_refs, and relevance text (Rules 3,4,5,7).
 */
function validateKnownTaxonomyRefs(p: CiteStageInput, errors: string[]): void {
  if (p.knownNodeIds.size === 0) return;
  const unknownRefs = p.taxonomyRefs.filter(ref => !p.knownNodeIds.has(ref.node_id));
  if (unknownRefs.length > 0) errors.push(`Unknown taxonomy node_id: ${unknownRefs.map(ref => ref.node_id).join(', ')}. Use only nodes from your taxonomy context.`);
}

function validatePolicyRefs(p: CiteStageInput, warnings: string[]): void {
  if (p.policyIds.size === 0) return;
  const policyIds = (p.policyRefs ?? [])
    .map(ref => typeof ref === 'string' ? ref : ref?.policy_id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const unknownPolicies = policyIds.filter(id => !p.policyIds.has(id));
  if (unknownPolicies.length > 0) warnings.push(`Unknown policy_refs: ${unknownPolicies.join(', ')}.`);
}

function validateRelevanceQuality(p: CiteStageInput, warnings: string[]): void {
  const weakRelevance = p.taxonomyRefs.filter(ref => (ref.relevance ?? '').trim().length < 40 || isFillerRelevance((ref.relevance ?? '').trim()));
  if (weakRelevance.length > 0) warnings.push(`taxonomy_refs with filler or too-short 'relevance' (≥40 chars): ${weakRelevance.map(ref => ref.node_id).join(', ')}. Explain the mechanism by which the node supports or complicates your claim.`);
}

function validateCitationNovelty(p: CiteStageInput, warnings: string[]): void {
  const priorRefs = new Set(p.priorTurns.filter(turn => turn.speaker === p.speaker).slice(-2).flatMap(turn => (turn.taxonomy_refs ?? []).map(ref => ref.node_id)));
  if (priorRefs.size === 0 || p.taxonomyRefs.length === 0) return;
  if (!p.taxonomyRefs.some(ref => !priorRefs.has(ref.node_id))) warnings.push('No new taxonomy_refs — cite at least one node not used in your last 2 turns.');
}

function validateTargetCoverage(p: CiteStageInput, warnings: string[]): void {
  if (!p.targetNodes || p.targetNodes.length === 0) return;
  const citedIds = new Set(p.taxonomyRefs.map(ref => ref.node_id));
  const missing = p.targetNodes.filter(id => !citedIds.has(id));
  if (missing.length > 0) warnings.push(`Planned target_nodes missing from taxonomy_refs: ${missing.join(', ')}. The plan committed to engaging these nodes.`);
}

function finalizeCiteValidation(p: CiteStageInput, errors: string[], warnings: string[]): StageValidationResult {
  const result = {
    pass: errors.length === 0,
    repairHints: [...errors, ...warnings],
    errorHints: errors,
    failedDimension: errors.length > 0 ? 'grounding' as const : undefined,
  };
  getGlobalRecorder()?.record({
    type: result.pass ? 'turn.validate' : 'turn.stage.validation.fail',
    component: 'turn-validator', level: result.pass ? 'info' : 'warn',
    message: `cite validation ${result.pass ? 'passed' : 'failed'}: ${errors.length} error(s), ${warnings.length} warning(s)`,
    data: { stage: 'cite', pass: result.pass, error_count: errors.length, warning_count: warnings.length, taxonomy_refs_count: p.taxonomyRefs.length },
  });
  return result;
}

type CiteStageInput = {
  taxonomyRefs: TaxonomyRef[];
  policyRefs?: (string | { policy_id: string; relevance?: string })[];
  knownNodeIds: Set<string>;
  policyIds: Set<string>;
  priorTurns: readonly TranscriptEntry[];
  speaker: SpeakerId | string;
  targetNodes?: string[];
};

export function validateCiteStage(p: CiteStageInput): StageValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  validateKnownTaxonomyRefs(p, errors);
  validatePolicyRefs(p, warnings);

  validateRelevanceQuality(p, warnings);
  validateCitationNovelty(p, warnings);

  validateTargetCoverage(p, warnings);
  return finalizeCiteValidation(p, errors, warnings);
}

/**
 * Validate the plan stage output. Checks strategic_goal, planned_moves (canonical moves,
 * substantive detail, count), argument_sketch, anticipated_responses, and target_claims.
 */
function validatePlanGoal(p: PlanStageInput, sink: ValidationSink): void {
  const length = (p.plan.strategic_goal ?? '').trim().length;
  const pass = length >= 30;
  sink.details.push({ rule: 'strategic_goal ≥30 chars', pass, value: `${length} chars` });
  if (!pass) sink.errors.push('strategic_goal is missing or too short (≥30 chars). Provide a clear one-liner that guides the entire turn.');
}

function validatePlannedMoves(p: PlanStageInput, sink: ValidationSink): void {
  const moves = p.plan.planned_moves ?? [];
  const nonCanonical = moves.filter(move => !MOVE_CATALOG.has(resolveMoveName(move.move)));
  sink.details.push({ rule: 'planned_moves canonical', pass: nonCanonical.length === 0, value: `${moves.length} move(s)${nonCanonical.length > 0 ? `, ${nonCanonical.length} non-canonical` : ''}` });
  for (const move of nonCanonical) sink.warnings.push(`Unknown planned move "${move.move}". Use ONLY: ${MOVE_CATALOG_RAW.join(', ')}.`);
  const shortMoves = moves.filter(move => !move.detail || move.detail.trim().length < 20);
  sink.details.push({ rule: 'move details ≥20 chars', pass: shortMoves.length === 0, value: shortMoves.length === 0 ? 'all substantive' : `${shortMoves.length} too short` });
  for (const move of shortMoves) sink.errors.push(`Planned move "${move.move}" has missing or too-short detail (≥20 chars). Explain what you will argue.`);
  const countPass = moves.length >= 1 && moves.length <= 5;
  sink.details.push({ rule: 'move count 1-5', pass: countPass, value: `${moves.length}` });
  if (moves.length === 0) sink.errors.push('planned_moves is empty — plan at least one dialectical move.');
  else if (moves.length > 5) sink.warnings.push(`${moves.length} planned moves is over-ambitious — target 1–5 moves per turn.`);
}

function validatePlanSketch(p: PlanStageInput, sink: ValidationSink): void {
  const length = (p.plan.argument_sketch ?? '').trim().length;
  const pass = length >= 50;
  sink.details.push({ rule: 'argument_sketch ≥50 chars', pass, value: `${length} chars` });
  if (!pass) sink.errors.push('argument_sketch is missing or too short (≥50 chars). Outline your core argumentative strategy.');
}

function validatePlanResponses(p: PlanStageInput, sink: ValidationSink): void {
  const responses = p.plan.anticipated_responses ?? [];
  const pass = responses.length > 0;
  sink.details.push({ rule: 'anticipated_responses', pass, value: `${responses.length} response(s)` });
  if (!pass) sink.warnings.push('anticipated_responses is empty — anticipate at least one counterargument.');
}

function validatePlanTargets(p: PlanStageInput, sink: ValidationSink): void {
  if (p.isFirstRound) {
    sink.details.push({ rule: 'target_claims', pass: true, value: 'skipped (first round)' });
    return;
  }
  const targets = p.plan.target_claims ?? [];
  const pass = targets.length > 0;
  sink.details.push({ rule: 'target_claims', pass, value: pass ? targets.join(', ') : '(none)' });
  if (!pass) sink.warnings.push('target_claims is empty — identify at least one prior claim to address.');
}

function finalizePlanValidation(p: PlanStageInput, sink: ValidationSink): StageValidationResult {
  const result = {
    pass: sink.errors.length === 0,
    repairHints: [...sink.errors, ...sink.warnings],
    errorHints: sink.errors,
    details: sink.details,
    failedDimension: sink.errors.length > 0 ? 'plan' as const : undefined,
  };
  getGlobalRecorder()?.record({
    type: result.pass ? 'turn.validate' : 'turn.stage.validation.fail',
    component: 'turn-validator', level: result.pass ? 'info' : 'warn',
    message: `plan validation ${result.pass ? 'passed' : 'failed'}: ${sink.errors.length} error(s), ${sink.warnings.length} warning(s)`,
    data: { stage: 'plan', pass: result.pass, error_count: sink.errors.length, warning_count: sink.warnings.length, move_count: (p.plan.planned_moves ?? []).length },
  });
  return result;
}

type PlanStageInput = {
  plan: import('../types.js').PlanWorkProduct;
  isFirstRound: boolean;
};

export function validatePlanStage(p: PlanStageInput): StageValidationResult {
  const sink: ValidationSink = { errors: [], warnings: [], details: [] };

  validatePlanGoal(p, sink);

  validatePlannedMoves(p, sink);

  validatePlanSketch(p, sink);
  validatePlanResponses(p, sink);

  validatePlanTargets(p, sink);
  return finalizePlanValidation(p, sink);
}
