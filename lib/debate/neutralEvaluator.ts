// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Persona-Free Evaluator — independent, neutral reading of debate claims.
 *
 * Reads the debate transcript with persona labels stripped (Speaker A/B/C),
 * no POV taxonomy, no persona descriptions. Produces structured evaluations
 * at three checkpoints (baseline, midpoint, final) for display alongside
 * the persona-grounded synthesis.
 *
 * Design: the evaluator never influences debater behavior, moderator selection,
 * or the synthesis. Users see both views and any divergence between them.
 */

import type { AIAdapter } from './aiAdapter.js';
import type {
  TranscriptEntry,
  SpeakerId,
  ContextSummary,
} from './types.js';
import { POVER_INFO } from './types.js';
import {
  stripCodeFences,
  parseJsonRobust,
} from './helpers.js';
import { loadProvisionalWeights } from './phaseTransitions.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

// ── Evaluator pin (t/1846) ────────────────────────────────
//
// Crux metrics are evaluator-model-relative (t/1835 probe: MAD 0.625 across
// evaluator families), so the neutral evaluator runs on a PINNED model recorded
// in calibration-config.json (`evaluator` block) — never the debate's own model.
// This fallback mirrors the config for browser contexts, same as the
// loadProvisionalWeights hardcoded fallback it sits behind.

/** Mirror of calibration-config.json `evaluator.model` for config-unreadable contexts. */
export const PINNED_EVALUATOR_MODEL = 'gemini-3.5-flash-lite';

/**
 * Evaluator output ceiling. Raised from 8192 (t/1846): the old ceiling silently
 * truncated long evaluations, and a truncated-then-salvaged response parsed as a
 * plausible 0-crux evaluation — corrupting crux metrics with fake zeros.
 */
export const EVALUATOR_MAX_TOKENS = 16384;

/**
 * Resolve the neutral-evaluator model: pinned config value unless the caller
 * passes an explicit experimental override (t/1835-style probes). Whatever this
 * returns is what gets stamped into the session as `evaluator_model_id`.
 */
export function resolveEvaluatorModel(override?: string): string {
  if (override) return override;
  return loadProvisionalWeights().evaluator?.model ?? PINNED_EVALUATOR_MODEL;
}

// ── Types ─────────────────────────────────────────────────

export type NeutralCheckpoint = 'baseline' | 'midpoint' | 'final';

export interface Crux {
  id: string;
  description: string;
  disagreement_type: 'empirical' | 'values' | 'definitional';
  speakers_involved: string[]; // ['A', 'B'] etc., never persona names
  status: 'addressed' | 'partially_addressed' | 'unaddressed';
  confidence: 'high' | 'medium' | 'low';
  /**
   * Embedding of `description`, computed at evaluation time when the adapter supports
   * embeddings (same backend/space as AN node embeddings). Enables semantic crux
   * matching in calibration extraction (t/1853). Absent on legacy sessions and when
   * no embedding backend is available.
   */
  embedding?: number[];
}

export interface EvaluatedClaim {
  id: string;
  speaker: string; // 'A' | 'B' | 'C'
  claim_text: string;
  neutral_assessment:
    | 'well_supported'
    | 'plausible_but_underdefended'
    | 'contested_unresolved'
    | 'refuted'
    | 'off_topic';
  reasoning: string; // max 2 sentences
  confidence: 'high' | 'medium' | 'low';
}

export interface NeutralEvaluation {
  checkpoint: NeutralCheckpoint;
  timestamp: string;
  cruxes: Crux[];
  claims: EvaluatedClaim[];
  overall_assessment: {
    strongest_unaddressed_claim_id: string | null;
    debate_is_engaging_real_disagreement: boolean;
    notes: string; // max 3 sentences
  };
  /** Diagnostics: the prompt sent to the LLM (anonymized transcript + instructions). */
  diagnostics_prompt?: string;
  /** Diagnostics: the raw unparsed LLM response before JSON extraction. */
  diagnostics_raw_response?: string;
  /** Diagnostics: LLM response time in milliseconds. */
  diagnostics_response_time_ms?: number;
  /**
   * The response did not strict-parse (truncation or malformed output), so crux/claim
   * content is unreliable — calibration extraction must treat this evaluation as ABSENT
   * (null metrics), never as a real 0-crux result (t/1846). Display may still show it.
   */
  evaluation_invalid?: boolean;
  /** Why the evaluation was marked invalid. `missing_lists`: the reply parsed but had no crux or claim list (t/3901). */
  invalid_reason?: 'parse_failed' | 'parse_salvaged' | 'missing_lists';
}

// ── Persona stripping ─────────────────────────────────────

/** Speaker label assignment — randomized per debate to prevent positional bias. */
export interface SpeakerMapping {
  /** Maps SpeakerId → neutral label ('Speaker A', 'Speaker B', 'Speaker C') */
  forward: Record<string, string>;
  /** Maps neutral label → SpeakerId (for UI re-attribution) */
  reverse: Record<string, string>;
}

/**
 * Build a randomized speaker mapping. Assignment is shuffled so that
 * 'accelerationist' is not always 'Speaker A'.
 */
export function buildSpeakerMapping(activePovers: SpeakerId[]): SpeakerMapping {
  const labels = ['Speaker A', 'Speaker B', 'Speaker C'];
  // Fisher-Yates shuffle on labels
  const shuffled = [...labels];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const forward: Record<string, string> = {};
  const reverse: Record<string, string> = {};
  const povers = activePovers.filter(p => p !== 'user');
  for (let i = 0; i < povers.length && i < shuffled.length; i++) {
    forward[povers[i]] = shuffled[i];
    reverse[shuffled[i]] = povers[i];
  }

  return { forward, reverse };
}

/** POV labels and persona names to strip from transcript text. */
const PERSONA_TERMS: Record<string, string[]> = {
  accelerationist: ['accelerationist', 'Accelerationist'],
  safetyist: ['safetyist', 'Safetyist'],
  skeptic: ['skeptic', 'Skeptic'],
};

/**
 * Strip persona labels from transcript content.
 * Replaces agent names and POV markers with neutral Speaker labels.
 */
function stripPersonaFromText(text: string, mapping: SpeakerMapping): string {
  let result = text;
  for (const [poverId, terms] of Object.entries(PERSONA_TERMS)) {
    const neutralLabel = mapping.forward[poverId];
    if (!neutralLabel) continue;
    for (const term of terms) {
      // Word-boundary replacement to avoid partial matches
      result = result.replace(new RegExp(`\\b${term}\\b`, 'g'), neutralLabel);
    }
  }
  return result;
}

/**
 * Format transcript for the neutral evaluator with all personas stripped.
 * Returns only the debate content — no taxonomy context, no personality descriptions.
 */
export function formatStrippedTranscript(
  transcript: TranscriptEntry[],
  mapping: SpeakerMapping,
  upToIndex?: number,
): string {
  const entries = upToIndex !== undefined
    ? transcript.slice(0, upToIndex + 1)
    : transcript;

  const parts: string[] = [];
  for (const e of entries) {
    // Skip system entries — they may contain POV-specific diagnostics
    if (e.type === 'system') continue;
    // Skip clarification/answer entries — pre-debate setup
    if (e.type === 'clarification' || e.type === 'answer') continue;

    const speaker = e.speaker === 'user'
      ? 'Moderator'
      : mapping.forward[e.speaker] ?? 'Unknown';

    const typeTag = e.type === 'opening' ? ' [opening]'
      : e.type === 'question' ? ' [question]'
      : e.type === 'fact-check' ? ' [fact-check]'
      : '';

    const content = stripPersonaFromText(
      typeof e.content === 'string' ? e.content : JSON.stringify(e.content),
      mapping,
    );

    parts.push(`${speaker}${typeTag}: ${content}`);
  }

  return parts.length > 0 ? parts.join('\n\n') : '(No debate content yet)';
}

// ── Evaluator prompt ──────────────────────────────────────

function neutralEvaluatorPrompt(
  checkpoint: NeutralCheckpoint,
  topic: string,
  strippedTranscript: string,
): string {
  const checkpointInstruction =
    checkpoint === 'baseline'
      ? 'This is the BASELINE evaluation after opening statements. Identify the initial positions, core disagreements, and cruxes as they appear at the start.'
      : checkpoint === 'midpoint'
      ? 'This is a MIDPOINT evaluation. Assess whether the debate is engaging the real disagreements or drifting. Compare the current state of claims against what a productive debate on this topic should address.'
      : 'This is the FINAL evaluation at debate conclusion. Produce your definitive assessment of all claims and cruxes.';

  return `You are an independent, neutral evaluator of a structured debate. You have NO affiliation with any speaker. You do not know the speakers' backgrounds, affiliations, or commitments. They are anonymous.

TOPIC: ${topic}

${checkpointInstruction}

INSTRUCTIONS:
1. Identify the CRUXES — the core disagreements that, if resolved, would change one or more speakers' conclusions. For each crux, classify whether it is empirical (resolvable by evidence), values-based (requires tradeoff negotiation), or definitional (requires term clarification). Assess whether the debate has addressed it.

2. Evaluate each substantive CLAIM made by any speaker. Assess it purely on the strength of the reasoning and evidence presented in the transcript — not on whether you agree with it. Use these categories:
   - well_supported: backed by specific evidence, clear reasoning, and not effectively challenged
   - plausible_but_underdefended: reasonable but lacking sufficient evidence or specificity
   - contested_unresolved: challenged by another speaker with neither side prevailing
   - refuted: effectively countered with no adequate response from the claimant
   - off_topic: does not bear on the core debate question

3. In the overall_assessment, identify the single strongest claim that has not been adequately addressed by opposing speakers. State whether the debate is engaging real disagreement (speakers are challenging each other's core reasoning) or performing disagreement (speakers are talking past each other or addressing peripheral points).

CONSTRAINTS:
- Never refer to speakers by anything other than their labels (Speaker A, Speaker B, Speaker C, Moderator).
- Base your assessments ONLY on what appears in the transcript. Do not bring outside knowledge about the topic.
- Keep reasoning fields to 2 sentences maximum.
- Return ONLY valid JSON matching the schema below. No markdown fences, no preamble.

OUTPUT SCHEMA:
{
  "checkpoint": "${checkpoint}",
  "cruxes": [
    {
      "id": "crux-1",
      "description": "The core question the speakers disagree about",
      "disagreement_type": "empirical | values | definitional",
      "speakers_involved": ["A", "B"],
      "status": "addressed | partially_addressed | unaddressed",
      "confidence": "high | medium | low"
    }
  ],
  "claims": [
    {
      "id": "claim-1",
      "speaker": "A | B | C",
      "claim_text": "Near-verbatim claim from the transcript",
      "neutral_assessment": "well_supported | plausible_but_underdefended | contested_unresolved | refuted | off_topic",
      "reasoning": "Max 2 sentences explaining the assessment",
      "confidence": "high | medium | low"
    }
  ],
  "overall_assessment": {
    "strongest_unaddressed_claim_id": "claim-N or null",
    "debate_is_engaging_real_disagreement": true,
    "notes": "Max 3 sentences summarizing the state of the debate from a neutral perspective"
  }
}

TRANSCRIPT:
${strippedTranscript}`;
}

// ── Evaluator runner ──────────────────────────────────────

export interface NeutralEvaluatorConfig {
  adapter: AIAdapter;
  topic: string;
  transcript: TranscriptEntry[];
  contextSummaries?: ContextSummary[];
  activePovers: SpeakerId[];
  model: string;
  /** Pre-built mapping for consistency across checkpoints within one debate. */
  speakerMapping?: SpeakerMapping;
}

/**
 * A reply can parse and still leave out a list; every reader of an evaluation takes both as arrays (t/3901). Such a
 * reply is marked invalid, so calibration treats it as absent instead of as "no cruxes".
 */
function withLists(parsed: NeutralEvaluation, checkpoint: NeutralCheckpoint): NeutralEvaluation {
  const reply: Partial<NeutralEvaluation> = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  const missing = (['cruxes', 'claims'] as const).filter(key => !Array.isArray(reply[key]));
  if (missing.length === 0) return parsed;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'neutral-evaluator', level: 'warn',
    message: `Neutral evaluation (${checkpoint}) reply had no ${missing.join(' or ')} list — marked evaluation_invalid`,
  });
  for (const key of missing) reply[key] = [];
  reply.evaluation_invalid = true;
  reply.invalid_reason ??= 'missing_lists';
  return reply as NeutralEvaluation;
}

/**
 * Whether the empty-cruxes retry replaces the first reply. It needs both lists: the retry is there for cruxes, not to
 * lose the claims (t/3901).
 */
function recoversCruxes(retry: NeutralEvaluation): boolean {
  return Array.isArray(retry.cruxes) && retry.cruxes.length > 0 && Array.isArray(retry.claims);
}

/** Why the empty-cruxes retry was not taken: it lost the claims, or it found no cruxes either. */
function recordFirstReplyKept(retry: NeutralEvaluation, checkpoint: NeutralCheckpoint): void {
  const lostClaims = Boolean(retry.cruxes?.length);
  getGlobalRecorder()?.record({
    type: lostClaims ? 'system.error' : 'system.info', component: 'neutral-evaluator', level: lostClaims ? 'warn' : 'info',
    message: `Neutral evaluation (${checkpoint}) empty-cruxes retry ${lostClaims
      ? 'had cruxes but no claims list — keeping the first reply'
      : 'also returned 0 cruxes — accepting as crux-free'}`,
  });
}

/**
 * Run a single neutral evaluation at the specified checkpoint.
 * Each checkpoint is independent — no memory of prior checkpoints.
 */
export async function runNeutralEvaluation(
  checkpoint: NeutralCheckpoint,
  config: NeutralEvaluatorConfig,
  upToTranscriptIndex?: number,
): Promise<NeutralEvaluation> {
  const mapping = config.speakerMapping ?? buildSpeakerMapping(config.activePovers);
  const strippedTranscript = formatStrippedTranscript(
    config.transcript,
    mapping,
    upToTranscriptIndex,
  );

  const prompt = neutralEvaluatorPrompt(checkpoint, config.topic, strippedTranscript);

  const evaluationSchema = {
    type: 'object',
    properties: {
      checkpoint: { type: 'string', enum: ['baseline', 'midpoint', 'final'] },
      timestamp: { type: 'string' },
      cruxes: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            description: { type: 'string' },
            disagreement_type: { type: 'string', enum: ['empirical', 'values', 'definitional'] },
            speakers_involved: { type: 'array', items: { type: 'string' } },
            status: { type: 'string', enum: ['addressed', 'partially_addressed', 'unaddressed'] },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          },
          required: ['id', 'description', 'disagreement_type', 'speakers_involved', 'status', 'confidence'],
        },
      },
      claims: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            speaker: { type: 'string' },
            claim_text: { type: 'string' },
            neutral_assessment: { type: 'string', enum: ['well_supported', 'plausible_but_underdefended', 'contested_unresolved', 'refuted', 'off_topic'] },
            reasoning: { type: 'string' },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          },
          required: ['id', 'speaker', 'claim_text', 'neutral_assessment', 'reasoning', 'confidence'],
        },
      },
      overall_assessment: {
        type: 'object',
        properties: {
          strongest_unaddressed_claim_id: { type: 'string', nullable: true },
          debate_is_engaging_real_disagreement: { type: 'boolean' },
          notes: { type: 'string' },
        },
        required: ['debate_is_engaging_real_disagreement', 'notes'],
      },
    },
    required: ['checkpoint', 'timestamp', 'cruxes', 'claims', 'overall_assessment'],
  };

  const startMs = Date.now();
  const result = await config.adapter.generateText(prompt, config.model, {
    temperature: 0.2,
    maxTokens: EVALUATOR_MAX_TOKENS,
    responseSchema: evaluationSchema,
  });
  const elapsedMs = Date.now() - startMs;

  let rawText = stripCodeFences(result);
  let parsed: NeutralEvaluation;
  // Strict parse first (t/1846): a response that only parses after robust salvage
  // is a truncation/malformation signal — its content may be a plausible partial
  // (e.g. 0 cruxes), so it is marked invalid for calibration rather than trusted.
  try {
    parsed = JSON.parse(rawText) as NeutralEvaluation;
  } catch (strictErr) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'neutral-evaluator', level: 'warn',
      message: `Neutral evaluation (${checkpoint}) failed strict JSON parse — retrying once before salvage (t/1875)`,
      error: { name: (strictErr as Error).name ?? 'Error', message: String(strictErr) },
    });
    // Retry once (t/1875): most truncations are stochastic length overruns and clear
    // on retry. Transport errors already have adapter-level retry; this targets
    // parse failures only. diagnostics_raw_response reflects the final attempt.
    try {
      getGlobalRecorder()?.record({
        type: 'ai.retry', component: 'neutral-evaluator', level: 'info',
        message: `Neutral evaluation (${checkpoint}) retry attempt`,
      });
      const retryResult = await config.adapter.generateText(prompt, config.model, {
        temperature: 0.2,
        maxTokens: EVALUATOR_MAX_TOKENS,
        responseSchema: evaluationSchema,
      });
      rawText = stripCodeFences(retryResult); // diagnostics: final attempt's response
      parsed = JSON.parse(rawText) as NeutralEvaluation;
      getGlobalRecorder()?.record({
        type: 'system.info', component: 'neutral-evaluator', level: 'info',
        message: `Neutral evaluation (${checkpoint}) retry succeeded`,
      });
    } catch (_retryErr) {
      // Retry also failed — salvage the final raw response
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'neutral-evaluator', level: 'warn',
        message: `Neutral evaluation (${checkpoint}) retry failed — attempting salvage; result will be marked evaluation_invalid`,
        error: { name: (_retryErr as Error).name ?? 'Error', message: String(_retryErr) },
      });
      try {
        const salvaged = parseJsonRobust(rawText);
        if (!salvaged || typeof salvaged !== 'object' || Array.isArray(salvaged)) {
          throw new Error(`salvage produced a non-object (${Array.isArray(salvaged) ? 'array' : typeof salvaged})`);
        }
        parsed = salvaged as NeutralEvaluation;
        parsed.evaluation_invalid = true;
        parsed.invalid_reason = 'parse_salvaged';
      } catch (salvageErr) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'neutral-evaluator', level: 'warn',
          message: `Neutral evaluation (${checkpoint}) unparseable even after salvage — returning invalid placeholder`,
          error: { name: (salvageErr as Error).name ?? 'Error', message: String(salvageErr) },
        });
        // Fallback: minimal placeholder for display; calibration treats it as absent.
        parsed = {
          checkpoint,
          timestamp: new Date().toISOString(),
          cruxes: [],
          claims: [],
          overall_assessment: {
            strongest_unaddressed_claim_id: null,
            debate_is_engaging_real_disagreement: true,
            notes: `Evaluation parse error. Raw response length: ${rawText.length} chars.`,
          },
          evaluation_invalid: true,
          invalid_reason: 'parse_failed',
        };
      }
    }
  }

  parsed = withLists(parsed, checkpoint);

  // Empty-cruxes retry (t/2153): a valid-JSON response with cruxes:[] is a model
  // capacity saturation signal on long debates — the lite model exhausts its effective
  // window before identifying cruxes, yet the JSON parses cleanly (no parse-fail retry
  // triggers). Retry once so calibration extraction gets a populated crux suite.
  // If the retry also returns [] the debate may genuinely be crux-free; accept it
  // without marking invalid (calibration still reads null via cruxes.length > 0 gate).
  if (!parsed.evaluation_invalid && Array.isArray(parsed.cruxes) && parsed.cruxes.length === 0) {
    getGlobalRecorder()?.record({
      type: 'system.info', component: 'neutral-evaluator', level: 'warn',
      message: `Neutral evaluation (${checkpoint}) valid parse returned 0 cruxes — retrying once (t/2153)`,
    });
    try {
      const emptyCruxRetryResult = await config.adapter.generateText(prompt, config.model, {
        temperature: 0.2,
        maxTokens: EVALUATOR_MAX_TOKENS,
        responseSchema: evaluationSchema,
      });
      const retryRaw = stripCodeFences(emptyCruxRetryResult);
      const retryParsed = JSON.parse(retryRaw) as NeutralEvaluation;
      if (recoversCruxes(retryParsed)) {
        parsed = retryParsed;
        rawText = retryRaw;
        getGlobalRecorder()?.record({
          type: 'system.info', component: 'neutral-evaluator', level: 'info',
          message: `Neutral evaluation (${checkpoint}) empty-cruxes retry recovered ${retryParsed.cruxes.length} cruxes`,
        });
      } else {
        recordFirstReplyKept(retryParsed, checkpoint);
      }
    } catch (emptyCruxRetryErr) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'neutral-evaluator', level: 'warn',
        message: `Neutral evaluation (${checkpoint}) empty-cruxes retry failed to parse — keeping original 0-crux result`,
        error: { name: (emptyCruxRetryErr as Error).name ?? 'Error', message: String(emptyCruxRetryErr) },
      });
    }
  }

  // Ensure checkpoint and timestamp are set correctly regardless of AI output
  parsed.checkpoint = checkpoint;
  parsed.timestamp = new Date().toISOString();

  // Attach diagnostics
  parsed.diagnostics_prompt = prompt;
  parsed.diagnostics_raw_response = rawText;
  parsed.diagnostics_response_time_ms = elapsedMs;

  // Crux description embeddings (t/1853): computed here — the one async context that
  // has the adapter — so calibration extraction can stay pure and match engine↔evaluator
  // cruxes semantically instead of by list position. Valid evaluations only (an invalid
  // eval is treated as absent by calibration, so embedding its cruxes is wasted calls).
  // Best-effort: on the first failure, stop rather than hammer a failing backend —
  // extraction treats missing embeddings as "instrument absent" (null), never as data.
  if (!parsed.evaluation_invalid && config.adapter.computeQueryEmbedding && Array.isArray(parsed.cruxes)) {
    for (const crux of parsed.cruxes) {
      if (typeof crux?.description !== 'string' || crux.description.length === 0) continue;
      try {
        const { vector } = await config.adapter.computeQueryEmbedding(crux.description.slice(0, 300));
        crux.embedding = vector;
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'neutral-evaluator', level: 'warn',
          message: `Crux embedding computation failed (${checkpoint}) — remaining cruxes left unembedded; semantic crux matching will read null for this evaluation`,
          error: { name: (err as Error).name ?? 'Error', message: String(err) },
        });
        break;
      }
    }
  }

  return parsed;
}

// ── Divergence computation ────────────────────────────────

export interface DivergenceItem {
  type: 'claim_assessment_mismatch' | 'crux_omitted' | 'crux_status_mismatch';
  description: string;
  neutral_view: string;
  concluding_view: string;
  severity: 'high' | 'medium' | 'low';
}

/**
 * Compare the final neutral evaluation against the persona synthesis.
 * Returns items where the two views diverge.
 */
export function computeDivergence(
  neutralEval: NeutralEvaluation,
  concludingAgreements: { point: string }[],
  concludingDisagreements: { point: string; positions?: { pover: string; stance: string }[] }[],
  concludingUnresolved: string[],
): DivergenceItem[] {
  const items: DivergenceItem[] = [];

  // 1. Claims the neutral evaluator marked 'refuted' or 'contested_unresolved'
  //    that don't appear in synthesis disagreements
  for (const claim of neutralEval.claims) {
    if (claim.neutral_assessment === 'refuted' || claim.neutral_assessment === 'contested_unresolved') {
      const claimLower = claim.claim_text.toLowerCase();
      const inDisagreements = concludingDisagreements.some(
        d => d.point.toLowerCase().includes(claimLower.slice(0, 40)) ||
             claimLower.includes(d.point.toLowerCase().slice(0, 40)),
      );
      const inAgreements = concludingAgreements.some(
        a => a.point.toLowerCase().includes(claimLower.slice(0, 40)),
      );

      if (inAgreements && !inDisagreements) {
        items.push({
          type: 'claim_assessment_mismatch',
          description: `Synthesis treats as agreed, but neutral evaluator assessed as ${claim.neutral_assessment}`,
          neutral_view: `${claim.claim_text} → ${claim.neutral_assessment}: ${claim.reasoning}`,
          concluding_view: 'Listed in areas of agreement',
          severity: claim.confidence === 'high' ? 'high' : 'medium',
        });
      }
    }
  }

  // 2. Cruxes the neutral evaluator identified that the synthesis missed entirely
  for (const crux of neutralEval.cruxes) {
    if (crux.status === 'unaddressed' && crux.confidence !== 'low') {
      const cruxLower = crux.description.toLowerCase();
      const inSynthesis =
        concludingDisagreements.some(d => d.point.toLowerCase().includes(cruxLower.slice(0, 40))) ||
        concludingUnresolved.some(u => u.toLowerCase().includes(cruxLower.slice(0, 40)));

      if (!inSynthesis) {
        items.push({
          type: 'crux_omitted',
          description: `Neutral evaluator identified an unaddressed crux that the synthesis did not surface`,
          neutral_view: `${crux.description} (${crux.disagreement_type}, ${crux.status})`,
          concluding_view: 'Not mentioned in disagreements or unresolved questions',
          severity: crux.confidence === 'high' ? 'high' : 'medium',
        });
      }
    }
  }

  // 3. Cruxes where both identified the issue but status differs
  for (const crux of neutralEval.cruxes) {
    if (crux.status === 'unaddressed') {
      const cruxLower = crux.description.toLowerCase();
      const matchedAgreement = concludingAgreements.find(
        a => a.point.toLowerCase().includes(cruxLower.slice(0, 40)) ||
             cruxLower.includes(a.point.toLowerCase().slice(0, 40)),
      );
      if (matchedAgreement) {
        items.push({
          type: 'crux_status_mismatch',
          description: `Synthesis considers resolved/agreed, but neutral evaluator sees it as unaddressed`,
          neutral_view: `${crux.description} → ${crux.status}`,
          concluding_view: `Listed as agreement: ${matchedAgreement.point}`,
          severity: 'high',
        });
      }
    }
  }

  return items;
}
