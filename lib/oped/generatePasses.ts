// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2654: the per-voice passes (coherence, readability, reflection), stage capture, and
// member composition extracted from generate.ts so every function stays at McCabe
// complexity ≤ 10. Behaviour-preserving: same prompts, recorder messages, stage order,
// and return shapes as the pre-refactor generate.ts. generate.ts keeps the public API
// (GenerateOpEdRequest, OpEdGeneratorDeps, OpEdProgressEvent, generateOpEdSet, …) and
// imports these helpers one-way; the type-only cycle (generate ↔ generatePasses) is
// erased at compile time.

import { stripCodeFences } from '../debate/helpers.js';
import { PRODUCT_NAME } from '../electron-shared/productName.js';
import type { AIAdapter } from '../debate/aiAdapter.js';
import type { PovKey } from '../debate/types.js';
import type { ScoredPovNode, ScoredSituationNode } from '../debate/taxonomyRelevance.js';
import {
  measureReadability,
  needsEdit,
  buildViolationsText,
  findIntroducedTells,
  splitLongParagraphs,
  type ReadabilityChecks,
  type ReadabilityTargets,
} from './readabilityMeasure.js';
import {
  COHERENCE_JUDGE_SCHEMA,
  normalizeJudgeResult,
  validFlags,
  buildCoherenceViolationsText,
  type CoherenceJudgeResult,
  type CoherenceJudgeCheck,
} from './coherenceCheck.js';
import {
  assembleCoherenceJudgePrompt,
  assembleCoherenceRewritePrompt,
  assembleReadabilityEditPrompt,
  assembleReflectionPrompt,
  assembleSourceBriefPrompt,
  type SourceBrief,
} from './promptLoader.js';
import type { OutletBandStyle } from './outletBands.js';
import { FABRICATED_LEDE_GUARD } from './opedGuards.js';
import type {
  CoherenceMeta,
  EditingMeta,
  OpEdGroundingRef,
  OpEdMember,
  OpEdSoulProvenance,
  OpEdStage,
  OpEdStageName,
} from './types.js';
import type { GenerateOpEdRequest, OpEdGeneratorDeps } from './generate.js';

// ── Soul shapes (t/2654: moved here; generate.ts imports them) ────────────────

export interface SoulVoice {
  disposition: string;
  style: string;
  reasoning: string;
  evidence: string;
  signature: string;
  prose_style: string;
  voice_hygiene: string;
}

export interface SoulDoc {
  label: string;
  personality: string;
  voice: SoulVoice;
  value_hierarchy: string[];
  epistemic_stance: string[];
  anti_patterns: string[];
}

/** A soul ready to voice one member: the document, the label the byline and prompt use, and which file
 *  it came from (`member.soul`, t/3960). */
export interface VoiceSoul {
  soul: SoulDoc;
  /** The POV label from the BASE soul, always: a tag never changes who is writing (CL t/3960#5). */
  label: string;
  /** The wing name from the tag registry, for the tagged member only. */
  wing?: string;
  provenance: OpEdSoulProvenance;
}

/** What a voice pass needs from the request, deps, soul and stage log. */
export interface VoicePassContext {
  pov: PovKey;
  request: GenerateOpEdRequest;
  deps: OpEdGeneratorDeps;
  stages: OpEdStage[];
  soul: SoulDoc;
  maxTokens: number;
}

export interface CoherencePassResult {
  body: string;
  meta?: CoherenceMeta;
}

export interface ReadabilityPassResult {
  body: string;
  meta?: EditingMeta;
}

type ReflClaim = { text: string; paragraph: number };

export type { ReflClaim };

export interface ReflectionPassResult {
  reflClaims?: ReflClaim[];
}

// ── Per-stage capture (t/171 — t/2654: moved verbatim from generate.ts) ───────

/** Max chars kept per captured prompt or output; past it the text is cut and marked (t/171). */
export const OPED_STAGE_TEXT_CAP = 200_000;

function capStageText(text: string, what: string, deps: OpEdGeneratorDeps, setId: string): string {
  if (text.length <= OPED_STAGE_TEXT_CAP) return text;
  const cut = text.length - OPED_STAGE_TEXT_CAP;
  deps.recorder?.record({
    type: 'system.error', component: 'opedGenerate', level: 'warn',
    message: `Op-ed ${what} is ${text.length} chars, over the ${OPED_STAGE_TEXT_CAP}-char capture cap — stored truncated by ${cut} chars (set=${setId}, t/171)`,
  });
  return `${text.slice(0, OPED_STAGE_TEXT_CAP)}…[truncated ${cut} chars]`;
}

/**
 * The ONE place a pipeline stage calls the model: forwards to adapter.generateText unchanged and appends the
 * call (prompt, raw output or error) to `stages` in the order it ran. A throw is recorded, then rethrown, so
 * every stage's existing error handling is unchanged.
 */
export async function callStage(
  stage: OpEdStageName,
  prompt: string,
  options: Parameters<AIAdapter['generateText']>[2],
  stages: OpEdStage[],
  request: GenerateOpEdRequest,
  deps: OpEdGeneratorDeps,
): Promise<string> {
  const attempt = stages.filter(s => s.stage === stage).length + 1;
  const model = request.params.model;
  const base = {
    stage, attempt, model, prompt: capStageText(prompt, `${stage} prompt`, deps, request.set_id),
    ...(options?.temperature !== undefined && { temperature: options.temperature }),
  };
  try {
    const raw = await deps.adapter.generateText(prompt, model, options);
    stages.push({ ...base, output: capStageText(raw, `${stage} output`, deps, request.set_id) });
    return raw;
  } catch (err) {
    stages.push({ ...base, output: '', error: String(err) });
    throw err;
  }
}

// ── Response schemas and shapes (t/2654: moved from generate.ts) ──────────────

const SOURCE_BRIEF_SCHEMA = {
  type: 'object',
  properties: {
    thesis: { type: 'string' },
    author: { type: 'string' },
    actor_type: { type: 'string' },
    stance: { type: 'string' },
    primary_recommendations: { type: 'array', items: { type: 'string' } },
    key_claims: { type: 'array', items: { type: 'string' } },
    readable: { type: 'boolean' },
  },
  required: ['thesis', 'author', 'actor_type', 'stance', 'primary_recommendations', 'key_claims', 'readable'],
} as const;

const REFLECTION_SCHEMA = {
  type: 'object',
  properties: {
    grounding_usage: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          reflection: { type: 'string' },
          // t/2938: per-element claim linkage is now emitted as claim NUMBERS
          // (integers into the numbered SOURCE_CLAIMS list) rather than re-copied
          // verbatim text — lower emission friction lifts the model off the empty
          // default, and code-side resolution (below) is authoritative, avoiding
          // paraphrase/mismatch drift. Legacy verbatim `document_claims` still
          // accepted for backward-compat with older prompts/callers.
          document_claim_refs: { type: 'array', items: { type: 'integer' } },
          document_claims: { type: 'array', items: { type: 'string' } },
        },
        required: ['id', 'reflection'],
      },
    },
    claims: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          paragraph: { type: 'integer' },
        },
        required: ['text', 'paragraph'],
      },
    },
  },
  required: ['grounding_usage'],
} as const;

const EDIT_SCHEMA = {
  type: 'object',
  properties: {
    body_markdown: { type: 'string' },
    changed: { type: 'boolean' },
    edit_notes: { type: 'string' },
  },
  required: ['body_markdown', 'changed', 'edit_notes'],
} as const;

export interface EssayResponse {
  headline: string;
  subtitle?: string;
  body_markdown: string;
  word_count?: number;
  stance?: string;
  rhetorical_meta?: string;
}

interface ReflectionResponse {
  grounding_usage: { id: string; reflection: string; document_claim_refs?: number[]; document_claims?: string[] }[];
  claims?: { text: string; paragraph: number }[];
}

interface EditResponse {
  body_markdown: string;
  changed: boolean;
  edit_notes?: string;
}

// ── Essay parsing and source brief (t/2654: extracted) ────────────────────────

export function parseEssayResponse(rawText: string, pov: PovKey): EssayResponse {
  if (!rawText.trim()) {
    throw new Error(`Voice generation returned empty response (pov=${pov})`);
  }
  try {
    return JSON.parse(stripCodeFences(rawText)) as EssayResponse;
  } catch (err) {
    // t/3013 sibling: a NON-empty but non-JSON essay response (the empty case is guarded above).
    // Most often a truncated response (token-budget exhaustion) leaving unterminated JSON, or the
    // model emitting prose / ```json fences that survive stripCodeFences. The old silent fallback
    // stored that raw text as body_markdown, which <Markdown> renders as a monospace code block
    // with an always-empty headline — a garbage-looking tab, not a clean failure. Throw instead so
    // runVoice's catch marks the voice status:'failed' + emits voice_failed → the existing
    // OpEdArticle failed-state notice renders cleanly.
    throw new Error(`Voice generation returned invalid JSON (pov=${pov}): ${String(err)}`);
  }
}

/** Step 0 of a set: extract the structured source brief (t/2654: extracted from generateOpEdSet).
 *  Non-fatal — returns undefined when the source is absent or the brief is judged unreadable. */
export async function fetchSourceBrief(
  sourceMaterial: string,
  request: GenerateOpEdRequest,
  deps: OpEdGeneratorDeps,
  setStages: OpEdStage[],
): Promise<SourceBrief | undefined> {
  const briefPrompt = assembleSourceBriefPrompt(deps.promptsDir, sourceMaterial, deps.topic);
  const briefRaw = await callStage('source-brief', briefPrompt, {
    maxTokens: 2000,
    temperature: 0.1,
    responseSchema: SOURCE_BRIEF_SCHEMA as Record<string, unknown>,
    signal: request.signal,
  }, setStages, request, deps);
  const parsed = JSON.parse(stripCodeFences(briefRaw)) as SourceBrief;
  // t/2807: Step-0 judged the supplied source unreadable — voices then generate
  // from topic only, silently ignoring the source the caller provided. Record it
  // so "source supplied but not represented" is diagnosable (via the host recorder).
  if (parsed.readable !== false) return parsed;
  deps.recorder?.record({
    type: 'system.error', component: 'oped-generate', level: 'warn',
    message: 'Op-ed source brief marked unreadable — generating from topic only despite a supplied source',
  });
  return undefined;
}

// ── Logical-coherence pass (t/3826 — t/2654: extracted) ───────────────────────

async function judgeCoherenceFlags(
  ctx: VoicePassContext,
  body: string,
  thesisText: string,
  valueHierarchyText: string,
): Promise<CoherenceJudgeCheck[]> {
  const judgePrompt = assembleCoherenceJudgePrompt(ctx.deps.promptsDir, body, thesisText, valueHierarchyText);
  const judgeRaw = await callStage('coherence-judge', judgePrompt, {
    maxTokens: 1200,
    temperature: 0.1,
    responseSchema: COHERENCE_JUDGE_SCHEMA as Record<string, unknown>,
    signal: ctx.request.signal,
  }, ctx.stages, ctx.request, ctx.deps);
  const judgeResult = JSON.parse(stripCodeFences(judgeRaw)) as CoherenceJudgeResult;
  return normalizeJudgeResult(judgeResult);
}

/** Flagged-judge base meta WITHOUT `rewritten`: each caller adds `rewritten` in the exact
 *  key order the pre-refactor literals had it (Quality p/122#12) — a spread base would
 *  otherwise pin `rewritten` before `body_length_after` and change the persisted JSON bytes. */
function flaggedCoherenceMeta(ctx: VoicePassContext, body: string, flags: CoherenceJudgeCheck[]): Omit<CoherenceMeta, 'rewritten'> {
  return {
    any_flagged: true,
    checks_fired: flags.map(f => f.check_id),
    flags: flags.map(f => ({ check_id: f.check_id, span_a: f.span_a, span_b: f.span_b, why: f.why })),
    judge_model: ctx.request.params.model,
    body_length_before: body.length,
  };
}

function cleanCoherenceMeta(ctx: VoicePassContext, body: string): CoherenceMeta {
  return {
    any_flagged: false,
    checks_fired: [],
    flags: [],
    judge_model: ctx.request.params.model,
    body_length_before: body.length,
    rewritten: false,
  };
}

async function applyCoherenceRewrite(
  ctx: VoicePassContext,
  body: string,
  checks: CoherenceJudgeCheck[],
  flags: CoherenceJudgeCheck[],
  thesisText: string,
  valueHierarchyText: string,
): Promise<CoherencePassResult> {
  const violationsText = buildCoherenceViolationsText(checks);
  const rewritePrompt = assembleCoherenceRewritePrompt(ctx.deps.promptsDir, body, violationsText);
  const rewriteRaw = await callStage('coherence-rewrite', rewritePrompt, {
    maxTokens: ctx.maxTokens,
    temperature: 0.3,
    signal: ctx.request.signal,
  }, ctx.stages, ctx.request, ctx.deps);
  const candidate = stripCodeFences(rewriteRaw).trim();

  if (!candidate) {
    ctx.deps.recorder?.record({
      type: 'system.error', component: 'opedGenerate', level: 'warn',
      message: `Op-ed coherence rewrite returned empty for pov=${ctx.pov} set=${ctx.request.set_id} — using original body`,
    });
    return {
      body,
      meta: {
        ...flaggedCoherenceMeta(ctx, body, flags),
        rewritten: false,
        reverted_reason: 'rewrite-returned-empty',
      },
    };
  }

  // Re-judge to verify the originally-flagged checks resolved.
  const reJudgePrompt = assembleCoherenceJudgePrompt(ctx.deps.promptsDir, candidate, thesisText, valueHierarchyText);
  const reJudgeRaw = await callStage('coherence-rejudge', reJudgePrompt, {
    maxTokens: 1200,
    temperature: 0.1,
    responseSchema: COHERENCE_JUDGE_SCHEMA as Record<string, unknown>,
    signal: ctx.request.signal,
  }, ctx.stages, ctx.request, ctx.deps);
  const reJudgeResult = JSON.parse(stripCodeFences(reJudgeRaw)) as CoherenceJudgeResult;
  const reChecks = normalizeJudgeResult(reJudgeResult);
  const origFlagIds = new Set(flags.map(f => f.check_id));
  const stillFlagged = validFlags(reChecks).filter(c => origFlagIds.has(c.check_id));

  if (stillFlagged.length > 0) {
    ctx.deps.recorder?.record({
      type: 'system.error', component: 'opedGenerate', level: 'warn',
      message: `Op-ed coherence rewrite did not resolve [${stillFlagged.map(c => c.check_id).join(', ')}] for pov=${ctx.pov} set=${ctx.request.set_id} — reverting to original body`,
    });
    return {
      body,
      meta: {
        ...flaggedCoherenceMeta(ctx, body, flags),
        body_length_after: candidate.length,
        rewritten: false,
        checks_still_flagged_after: stillFlagged.map(c => c.check_id),
        reverted_reason: `rewrite-did-not-resolve: ${stillFlagged.map(c => c.check_id).join(', ')}`,
      },
    };
  }

  return {
    body: candidate,
    meta: {
      ...flaggedCoherenceMeta(ctx, body, flags),
      body_length_after: candidate.length,
      rewritten: true,
      checks_still_flagged_after: [],
    },
  };
}

export async function runCoherencePass(ctx: VoicePassContext, body: string): Promise<CoherencePassResult> {
  if (!body.trim()) return { body };
  try {
    const thesisText = ctx.request.params.thesis?.trim() ?? '';
    const valueHierarchyText = ctx.soul.value_hierarchy.map((v, i) => `${i + 1}. ${v}`).join('\n');
    const checks = await judgeCoherenceFlags(ctx, body, thesisText, valueHierarchyText);
    const flags = validFlags(checks);
    if (flags.length === 0) {
      return { body, meta: cleanCoherenceMeta(ctx, body) };
    }
    return await applyCoherenceRewrite(ctx, body, checks, flags, thesisText, valueHierarchyText);
  } catch (err) {
    ctx.deps.recorder?.record({
      type: 'system.error', component: 'opedGenerate', level: 'warn',
      message: `Op-ed coherence pass failed for pov=${ctx.pov} set=${ctx.request.set_id}: ${String(err)} — using original body`,
    });
    return { body };
  }
}

// ── Readability edit pass (t/3707 — t/2654: extracted) ────────────────────────

function collectReadabilityFailures(checks: ReadabilityChecks, targets: ReadabilityTargets): string[] {
  const failed: string[] = [];
  if (checks.fkGrade > targets.fkMax) failed.push(`fk_grade=${checks.fkGrade.toFixed(1)}`);
  if (checks.maxParaWords > targets.maxParaWords) failed.push(`max_para_words=${checks.maxParaWords}`);
  if (checks.maxSentWords > targets.maxSentWords) failed.push(`max_sent_words=${checks.maxSentWords}`);
  return failed;
}

type EditAttempter = (temperature: number) => Promise<string | null>;

/** Recorder shorthands for the pass helpers (t/2654): the optional-call sites live
 *  here, out of the pass functions, so each pass stays at McCabe complexity ≤ 10. */
function recordPassWarn(ctx: VoicePassContext, message: string): void {
  ctx.deps.recorder?.record({
    type: 'system.error', component: 'opedGenerate', level: 'warn', message,
  });
}

function recordPassInfo(ctx: VoicePassContext, message: string, data: Record<string, unknown>): void {
  ctx.deps.recorder?.record({
    type: 'system.info', component: 'opedGenerate', level: 'info', message, data,
  });
}

function makeEditAttempter(
  ctx: VoicePassContext,
  beforeChecks: ReadabilityChecks,
  targets: ReadabilityTargets,
  style: OutletBandStyle | undefined,
  origWordCount: number,
  body: string,
): EditAttempter {
  return async (temperature: number): Promise<string | null> => {
    const violations = buildViolationsText(beforeChecks, targets);
    const editPrompt = assembleReadabilityEditPrompt(ctx.deps.promptsDir, body, violations, targets, style);
    const editRaw = await callStage('readability-edit', editPrompt, {
      maxTokens: ctx.maxTokens,
      temperature,
      responseSchema: EDIT_SCHEMA as Record<string, unknown>,
      signal: ctx.request.signal,
    }, ctx.stages, ctx.request, ctx.deps);
    const editParsed = JSON.parse(stripCodeFences(editRaw)) as EditResponse;
    const candidate = editParsed.body_markdown ?? '';
    // Word-count collapse guard: discard if >40% shorter than original
    const candidateWords = (candidate.match(/\b\S+\b/g) ?? []).length;
    if (!candidate.trim() || candidateWords < origWordCount * 0.6) return null;
    return candidate;
  };
}

async function chooseRetryBody(
  attemptEdit: EditAttempter,
  body: string,
  firstCandidate: string,
  beforeFk: number,
): Promise<string> {
  let chosenBody = firstCandidate;
  const firstChecks = measureReadability(firstCandidate);
  if (firstChecks.fkGrade > beforeFk) {
    try {
      const retryCandidate = await attemptEdit(0.2);
      if (retryCandidate !== null) {
        const retryTells = findIntroducedTells(body, retryCandidate);
        const retryChecks = measureReadability(retryCandidate);
        if (retryTells.length === 0 && retryChecks.fkGrade <= firstChecks.fkGrade) {
          chosenBody = retryCandidate;
        }
      }
    } catch {
      // retry failed — keep first attempt
    }
  }
  return chosenBody;
}

export async function runReadabilityPass(
  ctx: VoicePassContext,
  body: string,
  targets: ReadabilityTargets,
  style: OutletBandStyle | undefined,
): Promise<ReadabilityPassResult> {
  if (!body.trim()) return { body };
  const beforeChecks = measureReadability(body);
  if (!needsEdit(beforeChecks, targets)) return { body };
  const origWordCount = (body.match(/\b\S+\b/g) ?? []).length;
  const attemptEdit = makeEditAttempter(ctx, beforeChecks, targets, style, origWordCount, body);
  // The edited body lives in a holder object so the catch path sees exactly what the
  // pre-refactor outer `finalBody` held at throw time: the edit is committed to the holder
  // before the still-misses-target WARN is recorded, so a recorder that throws there leaves
  // the edited body on the completed member (Shared Lib review 6441835765).
  const edited: { finalBody: string } = { finalBody: body };
  try {
    return await applyEditOutcome(ctx, attemptEdit, body, edited, beforeChecks, targets);
  } catch (err) {
    // Non-fatal fallback — degrade to the body the holder reached (mirrors the reflection pass)
    recordPassWarn(ctx, `Op-ed edit pass failed for pov=${ctx.pov} set=${ctx.request.set_id}: ${String(err)} — using original body`);
    return {
      body: edited.finalBody,
      meta: revertedReadabilityMeta(beforeChecks, `error: ${String(err).slice(0, 120)}`),
    };
  }
}

/** The success path of the edit pass: first attempt → banned-tells check → FK retry →
 *  paragraph-split backstop → miss-target WARN. */
async function applyEditOutcome(
  ctx: VoicePassContext,
  attemptEdit: EditAttempter,
  body: string,
  edited: { finalBody: string },
  beforeChecks: ReadabilityChecks,
  targets: ReadabilityTargets,
): Promise<ReadabilityPassResult> {
  const firstCandidate = await attemptEdit(0.3);
  if (firstCandidate === null) {
    // Collapsed — fallback to original
    recordPassWarn(ctx, `Op-ed edit pass discarded (word-count collapse) for pov=${ctx.pov} set=${ctx.request.set_id} — using original body`);
    return { body, meta: revertedReadabilityMeta(beforeChecks, 'word-count-collapse') };
  }
  // Voice preservation: revert if the edit introduced banned tells absent from original
  const introducedTells = findIntroducedTells(body, firstCandidate);
  if (introducedTells.length > 0) {
    recordPassWarn(ctx, `Op-ed edit pass introduced banned tells [${introducedTells.join(', ')}] — reverting to original (pov=${ctx.pov} set=${ctx.request.set_id})`);
    return { body, meta: revertedReadabilityMeta(beforeChecks, `introduced-banned-tells: ${introducedTells.join(', ')}`) };
  }
  // Retry if first attempt made FK strictly worse — keep the better of the two
  edited.finalBody = await chooseRetryBody(attemptEdit, body, firstCandidate, beforeChecks.fkGrade);
  let afterChecks = measureReadability(edited.finalBody);
  let failedChecks = collectReadabilityFailures(afterChecks, targets);
  // Deterministic post-split backstop (t/3710): if the LLM edit pass still leaves an
  // over-long paragraph, split it at sentence boundaries and re-measure.
  if (afterChecks.maxParaWords > targets.maxParaWords) {
    edited.finalBody = splitLongParagraphs(edited.finalBody, targets.maxParaWords);
    afterChecks = measureReadability(edited.finalBody);
    failedChecks = collectReadabilityFailures(afterChecks, targets);
  }
  if (failedChecks.length > 0) {
    recordPassWarn(ctx, `Op-ed edit pass still misses target for pov=${ctx.pov} set=${ctx.request.set_id}: ${failedChecks.join(', ')} (FK before=${beforeChecks.fkGrade.toFixed(1)} after=${afterChecks.fkGrade.toFixed(1)})`);
  }
  return {
    body: edited.finalBody,
    meta: {
      edited: true,
      fk_before: parseFloat(beforeChecks.fkGrade.toFixed(2)),
      fk_after: parseFloat(afterChecks.fkGrade.toFixed(2)),
      checks_failed_after: failedChecks,
    },
  };
}

/** The unedited-member meta shape: every branch that gives up on the edit records
 *  fk_before === fk_after === the pre-edit grade plus a reverted_reason. */
function revertedReadabilityMeta(checks: ReadabilityChecks, reason: string): EditingMeta {
  return { edited: false, fk_before: checks.fkGrade, fk_after: checks.fkGrade, checks_failed_after: [], reverted_reason: reason };
}

// ── Grounding refs and reflection pass (t/2654: extracted) ────────────────────

export function buildGroundingRefs(
  pov: PovKey,
  groundingNodes: ScoredPovNode[],
  sitNodes: ScoredSituationNode[],
): OpEdGroundingRef[] {
  return [
    ...groundingNodes.map(({ node, score }) => ({
      node_id: node.id,
      label: node.label,
      category: String(node.category),
      pov,
      relevance: score.toFixed(4),
      how_reflected: '(not reported)',
    })),
    ...sitNodes.map(({ node, score }) => ({
      node_id: node.id,
      label: node.label,
      category: 'Situation',
      pov,
      relevance: score.toFixed(4),
      how_reflected: '(not reported)',
    })),
  ];
}

function buildGroundingList(nodes: ScoredPovNode[], sitNodes: ScoredSituationNode[]): string {
  const bdiLines = nodes.map(
    ({ node }) => `- [${node.id}] (bdi/${node.category}) ${node.label}`,
  );
  const sitLines = sitNodes.map(
    ({ node }) => `- [${node.id}] (situation/Situation) ${node.label}`,
  );
  return [...bdiLines, ...sitLines].join('\n');
}

function makeDocumentClaimResolver(keyClaims: string[]): (refs: number[] | undefined, legacy: string[] | undefined) => string[] {
  return (refs, legacy) => {
    if (refs?.length) {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const n of refs) {
        if (!Number.isInteger(n) || n < 1 || n > keyClaims.length) continue;
        const text = keyClaims[n - 1];
        if (!seen.has(text)) { seen.add(text); out.push(text); }
      }
      return out;
    }
    return legacy?.length ? legacy : [];
  };
}

async function runReflectionOnce(
  ctx: VoicePassContext,
  reflPrompt: string,
  reflMaxTokens: number,
  allGroundingRefs: OpEdGroundingRef[],
  resolveClaims: (refs: number[] | undefined, legacy: string[] | undefined) => string[],
  temperature: number,
): Promise<ReflClaim[] | undefined> {
  try {
    const reflRaw = await callStage('grounding-reflection', reflPrompt, {
      maxTokens: reflMaxTokens,
      temperature,
      responseSchema: REFLECTION_SCHEMA as Record<string, unknown>,
      signal: ctx.request.signal,
    }, ctx.stages, ctx.request, ctx.deps);
    const reflParsed = JSON.parse(stripCodeFences(reflRaw)) as ReflectionResponse;
    const usageMap = new Map(reflParsed.grounding_usage.map(u => [u.id, u]));
    for (const ref of allGroundingRefs) {
      const usage = usageMap.get(ref.node_id);
      if (usage) {
        ref.how_reflected = usage.reflection;
        const resolved = resolveClaims(usage.document_claim_refs, usage.document_claims);
        if (resolved.length) ref.document_claims = resolved;
      }
    }
    return reflParsed.claims?.length ? reflParsed.claims : undefined;
  } catch (err) {
    // Non-fatal — how_reflected stays '(not reported)', claims absent. Recorded so
    // it's visible (the bare swallow made four failures undiagnosable, t/2897).
    // 'system.error'+level:'warn' — the file's valid-EventType warn convention.
    ctx.deps.recorder?.record({
      type: 'system.error', component: 'opedGenerate', level: 'warn',
      message: `Op-ed reflection pass failed for pov=${ctx.pov} set=${ctx.request.set_id}: ${String(err)} — grounding how_reflected + claims will be absent`,
    });
    return undefined;
  }
}

export async function runReflectionPass(
  ctx: VoicePassContext,
  finalBody: string,
  groundingNodes: ScoredPovNode[],
  sitNodes: ScoredSituationNode[],
  allGroundingRefs: OpEdGroundingRef[],
  sourceBrief: SourceBrief | undefined,
): Promise<ReflectionPassResult> {
  if (allGroundingRefs.length === 0 || !finalBody) return {};
  const groundingList = buildGroundingList(groundingNodes, sitNodes);
  const keyClaims = sourceBrief?.key_claims ?? [];
  // t/2938: resolve model-emitted claim NUMBERS (1-indexed into the numbered
  // SOURCE_CLAIMS list) to authoritative verbatim claim text. Out-of-range/0/dup
  // refs are dropped — the model never re-copies claim text, so persisted
  // document_claims can't drift from the source brief. Legacy verbatim arrays
  // (older prompts) pass through unchanged via the resolver's fallback.
  const resolveClaims = makeDocumentClaimResolver(keyClaims);
  const reflPrompt = assembleReflectionPrompt(ctx.deps.promptsDir, finalBody, groundingList, numberedClaimsText(keyClaims));
  const reflMaxTokens = Math.max(4000, allGroundingRefs.length * 150 + 3000);
  const runReflection = (temperature: number) =>
    runReflectionOnce(ctx, reflPrompt, reflMaxTokens, allGroundingRefs, resolveClaims, temperature);

  const reflClaims = await runReflectionWithRetry(ctx, await runReflection(0.2), keyClaims.length, runReflection);
  return reflClaims ? { reflClaims } : {};
}

/** Numbers the source key claims for the reflection prompt; '(none)' when there are
 *  none, so the model sees an explicit empty list rather than silence. */
function numberedClaimsText(keyClaims: string[]): string {
  return keyClaims.length > 0 ? keyClaims.map((c, i) => `  ${i + 1}. ${c}`).join('\n') : '(none)';
}

/** Retry-on-empty insurance (t/2919): the reflection came back with no claims even
 *  though a source brief WITH key_claims existed — a "should-have-but-didn't". The
 *  ~50% systematic defect was FALSIFIED (22/22 on measurement, t/2919#1); this guards
 *  only the one residual a clean measurement can't exclude — a rare transient LLM
 *  empty/malformed response — the last un-excludable cause of the t/2897 "no Claims
 *  section" after topic-mode (t/2899), stale-build, and the validation regression
 *  (t/2908) were fixed. NOT reached for a legitimately-empty topic-mode reflection
 *  (keyClaimsCount === 0). Single retry at temp 0, fail-safe, logged so any real prod
 *  transient-empty rate becomes visible. Mirrors the narrate empty-entries gate (t/2872). */
async function runReflectionWithRetry(
  ctx: VoicePassContext,
  reflClaims: ReflClaim[] | undefined,
  keyClaimsCount: number,
  runReflection: (temperature: number) => Promise<ReflClaim[] | undefined>,
): Promise<ReflClaim[] | undefined> {
  if (reflClaims || keyClaimsCount === 0) return reflClaims;
  recordPassInfo(ctx, `Op-ed reflection returned no claims despite ${keyClaimsCount} source key_claims (pov=${ctx.pov} set=${ctx.request.set_id}) — retrying once (t/2919)`, { reason: 'reflection-retry', pov: ctx.pov, set_id: ctx.request.set_id, key_claims: keyClaimsCount });
  const retried = await runReflection(0);
  recordPassInfo(ctx, `Op-ed reflection retry ${retried ? 'succeeded' : 'still empty'} (pov=${ctx.pov} set=${ctx.request.set_id}) (t/2919)`, { reason: 'reflection-retry-outcome', pov: ctx.pov, set_id: ctx.request.set_id, succeeded: !!retried });
  return retried;
}

// ── Claims observability, lede guard, member composition (t/2654: extracted) ──

/** Claims-extraction observability (t/2898): record a per-member count — including
 *  the 0 case — so "zero claims extracted" is a visible recorded fact, not an
 *  inference from an absent field. document_claims_refs = grounding refs the
 *  reflection pass tied back to a source claim. */
export function recordClaimsExtracted(
  ctx: VoicePassContext,
  reflClaims: ReflClaim[] | undefined,
  allGroundingRefs: OpEdGroundingRef[],
): void {
  const documentClaimsRefs = allGroundingRefs.filter(r => r.document_claims?.length).length;
  ctx.deps.recorder?.record({
    type: 'system.info', component: 'opedGenerate', level: 'info',
    message: `Op-ed claims extracted for pov=${ctx.pov} set=${ctx.request.set_id}: claims=${reflClaims?.length ?? 0} document_claims_refs=${documentClaimsRefs}`,
    data: { pov: ctx.pov, set_id: ctx.request.set_id, claims_extracted: reflClaims?.length ?? 0, document_claims_refs: documentClaimsRefs },
  });
}

/** Guard scan: when newsHook was empty, check the lede (first 500 chars) for
 *  fabricated dated-event markers. Flag without mutating the body (t/2730). */
export function flagFabricatedLede(ctx: VoicePassContext, finalBody: string): boolean {
  const emptyHook = !ctx.request.params.newsHook?.trim();
  const fabricatedLede = emptyHook && FABRICATED_LEDE_GUARD.test(finalBody.slice(0, 500));
  if (fabricatedLede) {
    ctx.deps.recorder?.record({
      // 'system.error'+level:'warn' — 'system.warning' is not in the EventType union
      // (fixed in-scope, t/2898; TL-confirmed p/342#133).
      type: 'system.error', component: 'opedGenerate', level: 'warn',
      message: `FABRICATED_LEDE_GUARD matched for pov=${ctx.pov} set=${ctx.request.set_id} — empty-hook lede may contain invented dated event`,
    });
  }
  return fabricatedLede;
}

/** "By the Skeptic Camp (Critical wing), …": the camp stays the identity; the wing qualifies it (CL t/3960#5). */
function bylineFor(v: VoiceSoul): string {
  return `By the ${v.label} Camp${v.wing ? ` (${v.wing} wing)` : ''}, as modeled in ${PRODUCT_NAME}`;
}

/** "…the Critical wing of the Skeptic perspective" for the tagged member (CL t/3960#5). */
function disclosureFor(v: VoiceSoul): string {
  const perspective = v.wing ? `the ${v.wing} wing of the ${v.label} perspective` : `the ${v.label} perspective`;
  return `Generated by ${PRODUCT_NAME} to illustrate ${perspective}. Not authored by any person; not for submission or publication.`;
}

export function composeMember(f: {
  pov: PovKey;
  parsed: EssayResponse;
  body: string;
  voiced: VoiceSoul;
  actualWordCount: number;
  grounding: OpEdGroundingRef[];
  reflClaims: ReflClaim[] | undefined;
  fabricatedLede: boolean;
  editingMeta: EditingMeta | undefined;
  coherenceMeta: CoherenceMeta | undefined;
  stages: OpEdStage[];
}): OpEdMember {
  return {
    pov: f.pov,
    status: 'complete',
    headline: f.parsed.headline ?? '',
    subtitle: f.parsed.subtitle ?? '',
    body: f.body,
    byline: bylineFor(f.voiced),
    disclosure: disclosureFor(f.voiced),
    rhetorical_meta: f.parsed.rhetorical_meta ?? '',
    wordCount: f.actualWordCount,
    grounding: f.grounding,
    ...(f.reflClaims && { claims: f.reflClaims }),
    ...(f.fabricatedLede && { fabricated_lede: true as const }),
    ...(f.editingMeta && { editing_meta: f.editingMeta }),
    ...(f.coherenceMeta && { coherence_meta: f.coherenceMeta }),
    soul: f.voiced.provenance,
    stages: f.stages, // never empty here: the generation call always records itself
  };
}