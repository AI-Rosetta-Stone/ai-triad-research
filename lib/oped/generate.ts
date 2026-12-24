// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { join } from 'path';

import { ActionableError } from '../debate/errors.js';
import { getSoulDocument, resolvePoverInfo, type SoulProvenance } from '../debate/soulDocLoader.js';
import { SoulDocumentSchema, buildSoulProvenance } from '../debate/soulDocSchema.js';
import { applyTagSelection, checkTagScope } from '../debate/relevanceSelection.js';
import { TAG_BOOST_INCREMENT } from '../debate/debateConfig.js';
import type { PovNode } from '../debate/taxonomyTypes.js';
import { loadPovTagRegistry, validatePovTagSelection, tagSoulFileName, type AppliedTag, type TagSelection } from '../schema/povTags.js';
import type { AIAdapter } from '../debate/aiAdapter.js';
import type { PovKey } from '../debate/types.js';
import { stripCodeFences } from '../debate/helpers.js';
import type { ScoredPovNode, ScoredSituationNode } from '../debate/taxonomyRelevance.js';
import { scoreNodeRelevance, selectRelevantNodes, selectRelevantSituationNodes } from '../debate/taxonomyRelevance.js';
import { loadTaxonomy } from '../debate/taxonomyLoader.js';
import { computeEmbedding } from '../embeddings/onnxEmbedding.js';
import type { OpEdMember, OpEdParams, OpEdSet, OpEdGroundingRef, EditingMeta, CoherenceMeta, OpEdSoulProvenance, OpEdStage, OpEdStageName } from './types.js';
import { resolveOutletBand } from './outletBands.js';
import { loadAndAssemblePrompt, assembleReflectionPrompt, assembleSourceBriefPrompt, assembleReadabilityEditPrompt, assembleCoherenceJudgePrompt, assembleCoherenceRewritePrompt, type SourceBrief } from './promptLoader.js';
import { FABRICATED_LEDE_GUARD } from './opedGuards.js';
import { measureReadability, needsEdit, buildViolationsText, findIntroducedTells, splitLongParagraphs, DEFAULT_READABILITY_TARGETS } from './readabilityMeasure.js';
import { COHERENCE_JUDGE_SCHEMA, normalizeJudgeResult, validFlags, buildCoherenceViolationsText, type CoherenceJudgeResult } from './coherenceCheck.js';

// ── Public request / deps types ───────────────────────────────────────────────

export interface GenerateOpEdRequest {
  set_id: string;
  topic: string;
  params: OpEdParams;
  povs: PovKey[];
  /** Raw source markdown (pre-fetched from URL or extracted from document). Omit for topic-only requests. */
  sourceMaterial?: string;
  /** The URL `sourceMaterial` was fetched from — persisted as OpEdSet.source_url for
   *  provenance (t/2898). The app-half handler passes it; absent for topic runs. */
  sourceUrl?: string;
  /** The document file name (without path) — persisted as OpEdSet.source_name for
   *  provenance (t/2898). Absent for topic/url runs. */
  sourceName?: string;
  signal?: AbortSignal;
}

export interface OpEdGeneratorDeps {
  adapter: AIAdapter;
  /** Absolute path to dir containing op-ed-*.prompt files (shared PS+TS artifacts). */
  promptsDir: string;
  /** Repo root — locates soul-docs/ and taxonomy/embeddings data. */
  repoRoot: string;
  /** Optional recorder for guard warnings — pass getGlobalRecorder() from the host. */
  recorder?: { record: (event: Record<string, unknown>) => void } | null;
  /**
   * t/541: embeds the grounding query. Defaults to the in-process ONNX session (computeEmbedding), which
   * is today's behaviour. A host that already holds an embedding session (the server, with the worker
   * offload on) passes its own query embed so the op-ed run does not load a second session.
   */
  embedQuery?: (text: string) => Promise<number[]>;
}

// ── Progress event union ──────────────────────────────────────────────────────

export type OpEdProgressEvent =
  | { type: 'source_brief_done'; keyClaimsCount: number }
  | { type: 'source_brief_failed'; error: string }
  | { type: 'grounding_done'; nodeCount: number }
  | { type: 'grounding_failed'; error: string }
  | { type: 'voice_start'; pov: PovKey }
  | { type: 'voice_complete'; pov: PovKey; member: OpEdMember }
  | { type: 'voice_failed'; pov: PovKey; error: string; code?: string }
  | { type: 'voice_cancelled'; pov: PovKey }
  | { type: 'complete'; set: OpEdSet };

// ── Soul doc (internal) ───────────────────────────────────────────────────────

interface SoulVoice {
  disposition: string;
  style: string;
  reasoning: string;
  evidence: string;
  signature: string;
  prose_style: string;
  voice_hygiene: string;
}

interface SoulDoc {
  label: string;
  personality: string;
  voice: SoulVoice;
  value_hierarchy: string[];
  epistemic_stance: string[];
  anti_patterns: string[];
}

// ── Soul doc helpers ──────────────────────────────────────────────────────────

/** A soul ready to voice one member: the document, the label the byline and prompt use, and which file
 *  it came from (`member.soul`, t/3960). */
interface VoiceSoul {
  soul: SoulDoc;
  /** The POV label from the BASE soul, always: a tag never changes who is writing (CL t/3960#5). */
  label: string;
  /** The wing name from the tag registry, for the tagged member only. */
  wing?: string;
  provenance: OpEdSoulProvenance;
}

/** "Skeptic" for an untagged member; "Skeptic (Critical wing)" for the tagged one. */
function voiceName(v: VoiceSoul): string {
  return v.wing ? `${v.label} (${v.wing} wing)` : v.label;
}

/** "By the Skeptic Camp (Critical wing), …": the camp stays the identity; the wing qualifies it (CL t/3960#5). */
function bylineFor(v: VoiceSoul): string {
  return `By the ${v.label} Camp${v.wing ? ` (${v.wing} wing)` : ''}, as modeled in AI Rosetta Stone`;
}

/** "…the Critical wing of the Skeptic perspective" for the tagged member (CL t/3960#5). */
function disclosureFor(v: VoiceSoul): string {
  const perspective = v.wing ? `the ${v.wing} wing of the ${v.label} perspective` : `the ${v.label} perspective`;
  return `Generated by AI Rosetta Stone to illustrate ${perspective}. Not authored by any person; not for submission or publication.`;
}

function loadSoulDoc(pov: PovKey): VoiceSoul {
  // Uses soulDocLoader (same reader as the debate engine) so parity holds by construction (t/4007).
  // Shape-validated via getSoulDocument (not resolvePoverInfo which returns PovInfo — see tag path comment).
  const soulDoc = getSoulDocument(pov);
  const { soulProvenance } = resolvePoverInfo(pov);
  if (!soulProvenance) {
    throw new ActionableError({
      goal: 'Load base soul for op-ed generation',
      problem: `Soul provenance unavailable for ${pov} — file not found in soul-docs loader`,
      location: 'lib/oped/generate.ts — loadSoulDoc',
      nextSteps: [`Verify ${pov}.soul.json exists at lib/debate/soul-docs/`],
    });
  }
  return { soul: soulDoc as SoulDoc, label: soulDoc.label, provenance: { file: soulProvenance.file, hash: soulProvenance.hash } };
}

/** Exported for parity testing only (t/4007): op-ed base-soul provenance via the debate loader. */
export function opedSoulProvenance(pov: PovKey): SoulProvenance | undefined {
  return resolvePoverInfo(pov).soulProvenance;
}

// ── Tag pre-flight (t/3960; TL t/3960#3/#8, SO e/254#6) ──────────────────────────────────────────

/** Everything the run needs for its one tagged member, resolved BEFORE any generation starts. */
export interface OpEdTagPlan {
  selection: TagSelection;
  voice: VoiceSoul;
  /** All POV nodes of the tagged camp, for the tag filter in grounding. */
  campNodes: PovNode[];
}

function tagRefusal(problem: string, nextSteps: string[]): ActionableError {
  return new ActionableError({
    goal: 'Generate a tagged op-ed set',
    problem,
    location: 'lib/oped/generate.ts — preflightOpEdTag',
    nextSteps,
  });
}

/**
 * Resolve a request's tag before any generation, and REFUSE rather than degrade:
 *  - the tag must be registered for its POV, and that POV must be in `povs`;
 *  - the tag soul must load (through soulDocLoader only, so its path rule is t/3989's): no fallback to the
 *    base soul;
 *  - a Scope run on too few tagged nodes refuses (`checkTagScope`), instead of writing an essay on a handful
 *    of nodes behind a warning. Debates refuse the same way in their setup screens; only a debate's MID-RUN
 *    narrowing warns (one rule, two phases: TL t/3960#8).
 * Returns undefined for an untagged request. Callers that start generation from a request (the server route,
 * the IPC handler) may call this first to refuse synchronously; `generateOpEdSet` calls it again regardless.
 */
export function preflightOpEdTag(request: GenerateOpEdRequest, deps: OpEdGeneratorDeps): OpEdTagPlan | undefined {
  const selection = request.params.tagSelection;
  if (!selection) return undefined;
  const { pov, tag, mode } = selection;

  const problems = validatePovTagSelection(pov, tag);
  if (!request.povs.includes(pov)) problems.push(`tagSelection.pov "${pov}" is not one of the requested povs (${request.povs.join(', ')})`);
  if (problems.length > 0) {
    throw tagRefusal(problems.join('; '), ['Choose a registered tag for a requested POV, or omit tagSelection.']);
  }

  const wing = loadPovTagRegistry().povs[pov]!.find((e) => e.id === tag)!;
  const base = loadSoulDoc(pov);
  // The voice comes from the full, schema-validated tag document (t/4002): `resolvePoverInfo` returns a
  // PovInfo-typed identity view, so casting it to SoulDoc would let a shape change silently drop
  // `voice.*` / `anti_patterns` from the voice block. `resolvePoverInfo` is used for provenance only.
  const tagSoul = parseTagSoul(pov, tag, getSoulDocument(pov, tag));
  const { soulProvenance } = resolvePoverInfo(pov, { tag, mode });
  if (!soulProvenance) {
    throw tagRefusal(`Soul provenance unavailable for tag soul ${pov}:${tag} — file not found in soul-docs loader`, [
      `Verify ${tag} soul file exists at lib/debate/soul-docs/${tagSoulFileName(pov, tag)}`,
    ]);
  }
  // The byline and prompt keep the POV label: a tag selects a wing, it doesn't change who is writing
  // (CL t/3960#5; matches t/3988 for debates). The tag soul's own `label` is never used as the identity.
  const voice: VoiceSoul = {
    soul: tagSoul,
    label: base.label,
    wing: wing.label,
    provenance: { file: soulProvenance.file.split(/[\\/]/).pop()!, hash: soulProvenance.hash },
  };

  const taxonomy = loadTaxonomy(deps.repoRoot);
  const campNodes = (taxonomy[pov]?.nodes ?? []) as PovNode[];
  refuseThinTag(campNodes, embeddedNodeIds(taxonomy.embeddings), selection);
  return { selection, voice, campNodes };
}

/**
 * Validate a tag soul document against SoulDocumentSchema and return it as the op-ed SoulDoc (a structural
 * subset). A shape change refuses the request loudly instead of degrading the voice block (t/4002).
 */
function parseTagSoul(pov: PovKey, tag: string, doc: unknown): SoulDoc {
  const parsed = SoulDocumentSchema.safeParse(doc);
  if (parsed.success) return parsed.data;
  const where = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  throw tagRefusal(
    `The tag soul for ${pov}/${tag} is not a valid soul document (${where}), so its voice can't be built.`,
    [`Check lib/debate/soul-docs/${tagSoulFileName(pov, tag)} against SoulDocumentSchema (lib/debate/soulDocSchema.ts).`],
  );
}

/** Ids of nodes that have an embedding vector: the only nodes grounding can ever retrieve. */
function embeddedNodeIds(embeddings: Record<string, { vector?: unknown }> | undefined): Set<string> {
  return new Set(Object.entries(embeddings ?? {}).filter(([, e]) => Array.isArray(e?.vector)).map(([id]) => id));
}

/**
 * Refuse a tag the corpus can't support (CL p/736#27, #31, #44). The counts are of GROUNDABLE tagged nodes,
 * tagged AND embedded, because an unembedded node can never be retrieved (CL #44). Both pre-flight:
 *  - NO groundable node carries the tag, in EITHER mode. Scope would ground the wing on zero camp nodes
 *    (situations only) under its label; Prioritize would boost nothing while the byline still names the wing.
 *    Refused regardless of where the Scope floor ends up, and permanently (a tag can fall back to zero).
 *  - a Scope with too few groundable tagged nodes (`checkTagScope`; TL t/3960#3 cond 1).
 * Both refusals state the tagged count AND the groundable count, so a missing embedding is visible.
 */
function refuseThinTag(campNodes: PovNode[], embedded: ReadonlySet<string>, selection: TagSelection): void {
  const { pov, tag, mode } = selection;
  const taggedTotal = campNodes.filter((n) => (n.pov_tags ?? []).includes(tag)).length;
  const scope = checkTagScope(campNodes.filter((n) => embedded.has(n.id)), { tag, mode });
  const counts = `${taggedTotal} ${pov} node(s) tagged, ${scope.inScope.length} of them with an embedding`;
  if (scope.inScope.length === 0) {
    throw tagRefusal(
      `No groundable ${pov} node carries the tag "${tag}", so the ${tag} wing has nothing to ground on (${counts}).`,
      ['Tag nodes for this wing (t/3962) and make sure they have embeddings, or omit tagSelection.'],
    );
  }
  if (mode === 'scope' && !scope.sufficient) {
    throw tagRefusal(
      `Scope "${pov}/${tag}" has too few groundable tagged nodes to ground an essay (${counts}; checkTagScope judged it insufficient).`,
      ['Use Prioritize mode, which keeps every node and ranks tagged ones first.', 'Or tag (and embed) more nodes for this wing first.'],
    );
  }
}

/** The soul for one member: the tag soul for the tagged member, its base soul for every other. */
function voiceFor(pov: PovKey, plan: OpEdTagPlan | undefined, deps: OpEdGeneratorDeps): VoiceSoul {
  return plan && pov === plan.selection.pov ? plan.voice : loadSoulDoc(pov);
}

/** Attach what the tag did to its member; other members are returned untouched. */
function withAppliedTag(member: OpEdMember, applied: AppliedTag | undefined): OpEdMember {
  return applied ? { ...member, tag: applied } : member;
}

/** BDI grounding for one camp. The tag filter applies ONLY to the tagged camp; every other camp selects
 *  exactly as untagged (t/3960). Returns the applied-tag record for the tagged camp. */
function selectCampGrounding(
  pov: PovKey, campNodes: PovNode[], scores: Map<string, number>, plan: OpEdTagPlan | undefined, deps: OpEdGeneratorDeps,
  maxNodes: number,
): { grounding: ScoredPovNode[]; applied?: AppliedTag } {
  const tagged = plan && pov === plan.selection.pov ? applyOpEdTag(plan, scores) : undefined;
  if (tagged) {
    warnScopeNarrowing(tagged.applied, deps);
    warnUnembeddedTagged(tagged.applied, tagged.unembedded, deps);
  }
  const grounding = selectRelevantNodes(
    tagged?.nodes ?? campNodes,
    tagged?.scores ?? scores,
    undefined, // use default threshold
    2,         // minPerCategory
    maxNodes,  // maxTotal — params.maxGroundingNodes (t/203), default 12 like PS MaxGroundingNodes
  ).slice(0, maxNodes); // the per-camp diversity floor keeps 2 even when the cap is lower; the user's cap wins
  return { grounding, applied: tagged?.applied };
}

/** Fallback-path logging: a Scope run narrows the camp. Sufficient (the pre-flight passed), but visible. */
function warnScopeNarrowing(applied: AppliedTag, deps: OpEdGeneratorDeps): void {
  if (applied.mode !== 'scope' || applied.excludedUntagged === 0) return;
  deps.recorder?.record({
    type: 'system.error', component: 'oped-generate', level: 'warn',
    message: `Op-ed scope tag "${applied.pov}/${applied.tag}" excluded ${applied.excludedUntagged} ${applied.pov} nodes not tagged ${applied.tag} from grounding (${applied.included} tagged in scope)`,
  });
}

/** A tagged node with no embedding can never be scored, so it can never be grounded. Data-quality gap:
 *  surface it with the count, never absorb it (TL p/736#43). `included` already counts only what can ground. */
function warnUnembeddedTagged(applied: AppliedTag, unembedded: number, deps: OpEdGeneratorDeps): void {
  if (unembedded === 0) return;
  deps.recorder?.record({
    type: 'system.error', component: 'oped-generate', level: 'warn',
    message: `Op-ed tag "${applied.pov}/${applied.tag}": ${unembedded} tagged ${applied.pov} node(s) have no embedding and cannot ground (${applied.included} can)`,
  });
}

/** The tag filter for the tagged camp's grounding: the nodes to select from, the scores to rank by, and
 *  the applied-tag record with its counts (meanings per mode: APPLIED_TAG_COUNT_MEANING). `included` counts
 *  only tagged nodes that have a score (an embedding), since only those can be grounded or boosted; the rest
 *  are returned as `unembedded` for the WARN. The pre-flight floor (`refuseThinTag`) counts the same groundable set. */
function applyOpEdTag(plan: OpEdTagPlan, scores: Map<string, number>): { nodes: PovNode[]; scores: Map<string, number>; applied: AppliedTag; unembedded: number } {
  const { pov, tag, mode } = plan.selection;
  const { filteredNodes, excludedCount, boostIds } = applyTagSelection(plan.campNodes, { tag, mode });
  const taggedIds = mode === 'scope' ? filteredNodes.map((n) => n.id) : boostIds;
  const scorable = taggedIds.filter((id) => scores.has(id));
  const included = scorable.length;
  const boosted = new Map(scores);
  // Boost only nodes that have a score: an unembedded node must not acquire one from the boost alone.
  for (const id of boostIds) if (scores.has(id)) boosted.set(id, scores.get(id)! + TAG_BOOST_INCREMENT);
  return {
    nodes: filteredNodes,
    scores: mode === 'prioritize' ? boosted : scores,
    applied: { pov, tag, mode, included, excludedUntagged: excludedCount },
    unembedded: taggedIds.length - included,
  };
}

function buildVoiceBlock(soul: SoulDoc): string {
  const lines: string[] = [
    `PERSONALITY: ${soul.personality}`,
    `DISPOSITION: ${soul.voice.disposition}`,
    `RHETORICAL STYLE: ${soul.voice.style}`,
    `REASONING MODE: ${soul.voice.reasoning}`,
    `PREFERRED EVIDENCE: ${soul.voice.evidence}`,
    `SIGNATURE MOVE: ${soul.voice.signature}`,
    '',
    soul.voice.prose_style,
    '',
    soul.voice.voice_hygiene,
    '',
    'VALUE HIERARCHY (in priority order):',
    ...soul.value_hierarchy.map((v, i) => `  ${i + 1}. ${v}`),
    '',
    'EPISTEMIC STANCE:',
    ...soul.epistemic_stance.map(e => `  - ${e}`),
    '',
    'ANTI-PATTERNS (never do these):',
    ...soul.anti_patterns.map(a => `  - ${a}`),
  ];
  return lines.join('\n');
}

// ── Grounding text formatting ─────────────────────────────────────────────────

const VOICE_ONLY_GROUNDING = '(none — argue from your camp voice and general knowledge)';
const VOICE_ONLY_SITUATIONS = '(none supplied)';

export function parseNodeScope(description: string): { core: string; encompasses: string; excludes: string } {
  const eIdx = description.indexOf('\nEncompasses:');
  const xIdx = description.indexOf('\nExcludes:');
  const firstMarker = Math.min(
    eIdx === -1 ? Infinity : eIdx,
    xIdx === -1 ? Infinity : xIdx,
  );
  const core = firstMarker === Infinity ? description : description.slice(0, firstMarker);
  const extract = (marker: string, after: number): string => {
    if (after === -1) return '';
    const valueStart = after + marker.length;
    const nextNewline = description.indexOf('\n', valueStart);
    return (nextNewline === -1 ? description.slice(valueStart) : description.slice(valueStart, nextNewline)).trim();
  };
  return {
    core,
    encompasses: extract('\nEncompasses:', eIdx),
    excludes: extract('\nExcludes:', xIdx),
  };
}

function formatGroundingNodes(nodes: ScoredPovNode[]): string {
  if (nodes.length === 0) return VOICE_ONLY_GROUNDING;
  return nodes
    .map(({ node, score: _score }) => {
      const { core, encompasses, excludes } = parseNodeScope(node.description);
      const cappedCore = core.length > 240 ? core.slice(0, 240) + '…' : core;
      const lines = [`- [${node.id}] [${node.category}] ${node.label}: ${cappedCore}`];
      if (encompasses) lines.push(`    • Applies to: ${encompasses}`);
      if (excludes) lines.push(`    • Does NOT extend to: ${excludes}`);
      return lines.join('\n');
    })
    .join('\n');
}

function formatSituationNodes(nodes: ScoredSituationNode[]): string {
  if (nodes.length === 0) return VOICE_ONLY_SITUATIONS;
  return nodes
    .map(({ node, score: _score }) => {
      const desc = node.description.length > 300 ? node.description.slice(0, 300) + '…' : node.description;
      return `- [${node.id}] ${node.label}: ${desc}`;
    })
    .join('\n');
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

// ── Essay response schema ─────────────────────────────────────────────────────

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

const ESSAY_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    subtitle: { type: 'string' },
    body_markdown: { type: 'string' },
    word_count: { type: 'integer' },
    stance: { type: 'string', description: 'How the camp engages the source: agree/extend/rebut (or empty if no source)' },
    rhetorical_meta: { type: 'string', description: '2–3 sentences of meta-commentary on the rhetorical strategy this piece used' },
  },
  required: ['headline', 'body_markdown', 'word_count', 'rhetorical_meta'],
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

// ── Per-voice generation ──────────────────────────────────────────────────────

interface EssayResponse {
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

// ── Per-stage capture (t/171) ─────────────────────────────────────────────────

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
/** Generation tuning resolved from request params (t/203). Absent params get today's fixed values. */
export interface OpEdTuning { maxGroundingNodes: number; maxSituations: number; temperature: number; voiceOnly: boolean }
export const OPED_TUNING_DEFAULTS: Readonly<OpEdTuning> = { maxGroundingNodes: 12, maxSituations: 3, temperature: 0.8, voiceOnly: false };

/** A numeric param: absent -> default; non-finite -> default + WARN; out of range (or non-integer when
 *  `integer`) -> rounded and clamped + WARN. Never throws (t/203). */
function clampParam(name: string, value: unknown, def: number, min: number, max: number, integer: boolean, deps: OpEdGeneratorDeps): number {
  if (value === undefined) return def;
  const warn = (what: string) => deps.recorder?.record({
    type: 'system.error', component: 'opedGenerate', level: 'warn',
    message: `Op-ed params.${name}=${String(value)} ${what} (t/203)`,
  });
  if (typeof value !== 'number' || !Number.isFinite(value)) { warn(`is not a number — using the default ${def}`); return def; }
  const clamped = Math.min(max, Math.max(min, integer ? Math.round(value) : value));
  if (clamped !== value) warn(`is outside ${min}–${max}${integer ? ' (integer)' : ''} — using ${clamped}`);
  return clamped;
}

export function resolveOpEdTuning(params: OpEdParams, deps: OpEdGeneratorDeps): OpEdTuning {
  const d = OPED_TUNING_DEFAULTS;
  return {
    maxGroundingNodes: clampParam('maxGroundingNodes', params.maxGroundingNodes, d.maxGroundingNodes, 0, 40, true, deps),
    maxSituations: clampParam('maxSituations', params.maxSituations, d.maxSituations, 0, 15, true, deps),
    temperature: clampParam('temperature', params.temperature, d.temperature, 0, 2, false, deps),
    voiceOnly: params.voiceOnly === true,
  };
}

async function callStage(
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

interface VoiceGenerationContext {
  pov: PovKey;
  request: GenerateOpEdRequest;
  deps: OpEdGeneratorDeps;
  voiced: VoiceSoul;
  sourceBrief?: SourceBrief;
  stages: OpEdStage[];
  maxTokens: number;
  targetWords: number;
  band: ReturnType<typeof resolveOutletBand>;
  readTargets: NonNullable<ReturnType<typeof resolveOutletBand>['readability']>;
}

type CoherenceFlags = ReturnType<typeof validFlags>;

function coherenceFlagsMeta(flags: CoherenceFlags, body: string, request: GenerateOpEdRequest) {
  return {
    any_flagged: true,
    checks_fired: flags.map(flag => flag.check_id),
    flags: flags.map(flag => ({ check_id: flag.check_id, span_a: flag.span_a, span_b: flag.span_b, why: flag.why })),
    judge_model: request.params.model,
    body_length_before: body.length,
  };
}

async function runCoherenceRewrite(
  context: VoiceGenerationContext,
  body: string,
  thesisText: string,
  valueHierarchyText: string,
  flags: CoherenceFlags,
  checks: ReturnType<typeof normalizeJudgeResult>,
): Promise<{ body: string; meta: CoherenceMeta }> {
  const { pov, request, deps, stages, maxTokens } = context;
  const violationsText = buildCoherenceViolationsText(checks);
  const rewriteRaw = await callStage('coherence-rewrite', assembleCoherenceRewritePrompt(deps.promptsDir, body, violationsText), { maxTokens, temperature: 0.3, signal: request.signal }, stages, request, deps);
  const candidate = stripCodeFences(rewriteRaw).trim();
  if (!candidate) {
    deps.recorder?.record({ type: 'system.error', component: 'opedGenerate', level: 'warn', message: `Op-ed coherence rewrite returned empty for pov=${pov} set=${request.set_id} — using original body` });
    return { body, meta: { ...coherenceFlagsMeta(flags, body, request), rewritten: false, reverted_reason: 'rewrite-returned-empty' } };
  }
  const reJudgeRaw = await callStage('coherence-rejudge', assembleCoherenceJudgePrompt(deps.promptsDir, candidate, thesisText, valueHierarchyText), { maxTokens: 1200, temperature: 0.1, responseSchema: COHERENCE_JUDGE_SCHEMA as Record<string, unknown>, signal: request.signal }, stages, request, deps);
  const reChecks = normalizeJudgeResult(JSON.parse(stripCodeFences(reJudgeRaw)) as CoherenceJudgeResult);
  const originalFlagIds = new Set(flags.map(flag => flag.check_id));
  const stillFlagged = validFlags(reChecks).filter(check => originalFlagIds.has(check.check_id));
  if (stillFlagged.length > 0) {
    deps.recorder?.record({ type: 'system.error', component: 'opedGenerate', level: 'warn', message: `Op-ed coherence rewrite did not resolve [${stillFlagged.map(check => check.check_id).join(', ')}] for pov=${pov} set=${request.set_id} — reverting to original body` });
    return { body, meta: { ...coherenceFlagsMeta(flags, body, request), body_length_after: candidate.length, rewritten: false, checks_still_flagged_after: stillFlagged.map(check => check.check_id), reverted_reason: `rewrite-did-not-resolve: ${stillFlagged.map(check => check.check_id).join(', ')}` } };
  }
  return { body: candidate, meta: { ...coherenceFlagsMeta(flags, body, request), body_length_after: candidate.length, rewritten: true, checks_still_flagged_after: [] } };
}

async function runCoherencePass(context: VoiceGenerationContext, body: string): Promise<{ body: string; meta?: CoherenceMeta }> {
  if (!body.trim()) return { body };
  const { pov, request, deps, voiced, stages } = context;
  try {
    const valueHierarchyText = voiced.soul.value_hierarchy.map((value, index) => `${index + 1}. ${value}`).join('\n');
    const thesisText = request.params.thesis?.trim() ?? '';
    const judgeRaw = await callStage('coherence-judge', assembleCoherenceJudgePrompt(deps.promptsDir, body, thesisText, valueHierarchyText), { maxTokens: 1200, temperature: 0.1, responseSchema: COHERENCE_JUDGE_SCHEMA as Record<string, unknown>, signal: request.signal }, stages, request, deps);
    const checks = normalizeJudgeResult(JSON.parse(stripCodeFences(judgeRaw)) as CoherenceJudgeResult);
    const flags = validFlags(checks);
    if (flags.length === 0) {
      return { body, meta: { any_flagged: false, checks_fired: [], flags: [], judge_model: request.params.model, body_length_before: body.length, rewritten: false } };
    }
    return await runCoherenceRewrite(context, body, thesisText, valueHierarchyText, flags, checks);
  } catch (err) {
    deps.recorder?.record({ type: 'system.error', component: 'opedGenerate', level: 'warn', message: `Op-ed coherence pass failed for pov=${pov} set=${request.set_id}: ${String(err)} — using original body` });
    return { body };
  }
}

async function attemptReadabilityEdit(
  context: VoiceGenerationContext,
  body: string,
  beforeChecks: ReturnType<typeof measureReadability>,
  originalWordCount: number,
  temperature: number,
): Promise<string | null> {
  const { request, deps, stages, maxTokens, readTargets, band } = context;
  const violations = buildViolationsText(beforeChecks, readTargets);
  const prompt = assembleReadabilityEditPrompt(deps.promptsDir, body, violations, readTargets, band.style);
  const raw = await callStage('readability-edit', prompt, { maxTokens, temperature, responseSchema: EDIT_SCHEMA as Record<string, unknown>, signal: request.signal }, stages, request, deps);
  const parsed = JSON.parse(stripCodeFences(raw)) as EditResponse;
  const candidate = parsed.body_markdown ?? '';
  const candidateWords = (candidate.match(/\b\S+\b/g) ?? []).length;
  return !candidate.trim() || candidateWords < originalWordCount * 0.6 ? null : candidate;
}

async function chooseReadabilityCandidate(
  context: VoiceGenerationContext,
  originalBody: string,
  firstCandidate: string,
  beforeChecks: ReturnType<typeof measureReadability>,
  originalWordCount: number,
): Promise<string> {
  const firstChecks = measureReadability(firstCandidate);
  if (firstChecks.fkGrade <= beforeChecks.fkGrade) return firstCandidate;
  try {
    const retryCandidate = await attemptReadabilityEdit(context, originalBody, beforeChecks, originalWordCount, 0.2);
    if (retryCandidate !== null) {
      const retryTells = findIntroducedTells(originalBody, retryCandidate);
      const retryChecks = measureReadability(retryCandidate);
      if (retryTells.length === 0 && retryChecks.fkGrade <= firstChecks.fkGrade) return retryCandidate;
    }
  } catch {
    // Retry failure keeps the first candidate, as before.
  }
  return firstCandidate;
}

function failedReadabilityChecks(checks: ReturnType<typeof measureReadability>, targets: VoiceGenerationContext['readTargets']): string[] {
  const failed: string[] = [];
  if (checks.fkGrade > targets.fkMax) failed.push(`fk_grade=${checks.fkGrade.toFixed(1)}`);
  if (checks.maxParaWords > targets.maxParaWords) failed.push(`max_para_words=${checks.maxParaWords}`);
  if (checks.maxSentWords > targets.maxSentWords) failed.push(`max_sent_words=${checks.maxSentWords}`);
  return failed;
}

function applyParagraphBackstop(body: string, targets: VoiceGenerationContext['readTargets']) {
  let afterChecks = measureReadability(body);
  if (afterChecks.maxParaWords > targets.maxParaWords) {
    body = splitLongParagraphs(body, targets.maxParaWords);
    afterChecks = measureReadability(body);
  }
  return { body, afterChecks, failedChecks: failedReadabilityChecks(afterChecks, targets) };
}

function recordVoiceWarning(context: VoiceGenerationContext, message: string): void {
  context.deps.recorder?.record({ type: 'system.error', component: 'opedGenerate', level: 'warn', message });
}

async function runReadabilityPass(context: VoiceGenerationContext, originalBody: string, body: string): Promise<{ body: string; meta?: EditingMeta }> {
  if (!originalBody.trim()) return { body };
  const { readTargets, pov, request } = context;
  const beforeChecks = measureReadability(body);
  if (!needsEdit(beforeChecks, readTargets)) return { body };
  const originalWordCount = (body.match(/\b\S+\b/g) ?? []).length;
  try {
    const firstCandidate = await attemptReadabilityEdit(context, body, beforeChecks, originalWordCount, 0.3);
    if (firstCandidate === null) {
      recordVoiceWarning(context, `Op-ed edit pass discarded (word-count collapse) for pov=${pov} set=${request.set_id} — using original body`);
      return { body, meta: { edited: false, fk_before: beforeChecks.fkGrade, fk_after: beforeChecks.fkGrade, checks_failed_after: [], reverted_reason: 'word-count-collapse' } };
    }
    const introducedTells = findIntroducedTells(body, firstCandidate);
    if (introducedTells.length > 0) {
      recordVoiceWarning(context, `Op-ed edit pass introduced banned tells [${introducedTells.join(', ')}] — reverting to original (pov=${pov} set=${request.set_id})`);
      return { body, meta: { edited: false, fk_before: beforeChecks.fkGrade, fk_after: beforeChecks.fkGrade, checks_failed_after: [], reverted_reason: `introduced-banned-tells: ${introducedTells.join(', ')}` } };
    }
    const chosenBody = await chooseReadabilityCandidate(context, body, firstCandidate, beforeChecks, originalWordCount);
    const result = applyParagraphBackstop(chosenBody, readTargets);
    if (result.failedChecks.length > 0) {
      recordVoiceWarning(context, `Op-ed edit pass still misses target for pov=${pov} set=${request.set_id}: ${result.failedChecks.join(', ')} (FK before=${beforeChecks.fkGrade.toFixed(1)} after=${result.afterChecks.fkGrade.toFixed(1)})`);
    }
    return { body: result.body, meta: { edited: true, fk_before: parseFloat(beforeChecks.fkGrade.toFixed(2)), fk_after: parseFloat(result.afterChecks.fkGrade.toFixed(2)), checks_failed_after: result.failedChecks } };
  } catch (err) {
    recordVoiceWarning(context, `Op-ed edit pass failed for pov=${pov} set=${request.set_id}: ${String(err)} — using original body`);
    return { body, meta: { edited: false, fk_before: beforeChecks.fkGrade, fk_after: beforeChecks.fkGrade, checks_failed_after: [], reverted_reason: `error: ${String(err).slice(0, 120)}` } };
  }
}

function buildInitialGroundingRefs(pov: PovKey, groundingNodes: ScoredPovNode[], sitNodes: ScoredSituationNode[]): OpEdGroundingRef[] {
  return [
    ...groundingNodes.map(({ node, score }) => ({ node_id: node.id, label: node.label, category: String(node.category), pov, relevance: score.toFixed(4), how_reflected: '(not reported)' })),
    ...sitNodes.map(({ node, score }) => ({ node_id: node.id, label: node.label, category: 'Situation', pov, relevance: score.toFixed(4), how_reflected: '(not reported)' })),
  ];
}

function resolveDocumentClaims(refs: number[] | undefined, legacy: string[] | undefined, keyClaims: string[]): string[] {
  if (!refs?.length) return legacy?.length ? legacy : [];
  const seen = new Set<string>();
  const resolved: string[] = [];
  for (const ref of refs) {
    if (!Number.isInteger(ref) || ref < 1 || ref > keyClaims.length) continue;
    const text = keyClaims[ref - 1];
    if (!seen.has(text)) {
      seen.add(text);
      resolved.push(text);
    }
  }
  return resolved;
}

function applyReflectionResponse(parsed: ReflectionResponse, refs: OpEdGroundingRef[], keyClaims: string[]): void {
  const usageMap = new Map(parsed.grounding_usage.map(usage => [usage.id, usage]));
  for (const ref of refs) {
    const usage = usageMap.get(ref.node_id);
    if (!usage) continue;
    ref.how_reflected = usage.reflection;
    const resolved = resolveDocumentClaims(usage.document_claim_refs, usage.document_claims, keyClaims);
    if (resolved.length) ref.document_claims = resolved;
  }
}

async function runReflectionAttempt(
  context: VoiceGenerationContext,
  prompt: string,
  maxTokens: number,
  refs: OpEdGroundingRef[],
  keyClaims: string[],
  temperature: number,
): Promise<{ claims?: { text: string; paragraph: number }[]; gotClaims: boolean }> {
  const { pov, request, deps, stages } = context;
  try {
    const raw = await callStage('grounding-reflection', prompt, { maxTokens, temperature, responseSchema: REFLECTION_SCHEMA as Record<string, unknown>, signal: request.signal }, stages, request, deps);
    const parsed = JSON.parse(stripCodeFences(raw)) as ReflectionResponse;
    applyReflectionResponse(parsed, refs, keyClaims);
    return { claims: parsed.claims?.length ? parsed.claims : undefined, gotClaims: Boolean(parsed.claims?.length) };
  } catch (err) {
    deps.recorder?.record({ type: 'system.error', component: 'opedGenerate', level: 'warn', message: `Op-ed reflection pass failed for pov=${pov} set=${request.set_id}: ${String(err)} — grounding how_reflected + claims will be absent` });
    return { gotClaims: false };
  }
}

async function retryEmptyReflection(
  context: VoiceGenerationContext,
  prompt: string,
  maxTokens: number,
  refs: OpEdGroundingRef[],
  keyClaims: string[],
): Promise<{ text: string; paragraph: number }[] | undefined> {
  const { pov, request, deps } = context;
  deps.recorder?.record({
    type: 'system.info', component: 'opedGenerate', level: 'info',
    message: `Op-ed reflection returned no claims despite ${keyClaims.length} source key_claims (pov=${pov} set=${request.set_id}) — retrying once (t/2919)`,
    data: { reason: 'reflection-retry', pov, set_id: request.set_id, key_claims: keyClaims.length },
  });
  const retried = await runReflectionAttempt(context, prompt, maxTokens, refs, keyClaims, 0);
  deps.recorder?.record({
    type: 'system.info', component: 'opedGenerate', level: 'info',
    message: `Op-ed reflection retry ${retried.gotClaims ? 'succeeded' : 'still empty'} (pov=${pov} set=${request.set_id}) (t/2919)`,
    data: { reason: 'reflection-retry-outcome', pov, set_id: request.set_id, succeeded: retried.gotClaims },
  });
  return retried.claims;
}

async function runGroundingReflection(
  context: VoiceGenerationContext,
  body: string,
  groundingNodes: ScoredPovNode[],
  sitNodes: ScoredSituationNode[],
  refs: OpEdGroundingRef[],
): Promise<{ text: string; paragraph: number }[] | undefined> {
  if (refs.length === 0 || !body) return undefined;
  const { deps, sourceBrief } = context;
  const keyClaims = sourceBrief?.key_claims ?? [];
  const sourceClaims = keyClaims.length > 0 ? keyClaims.map((claim, index) => `  ${index + 1}. ${claim}`).join('\n') : '(none)';
  const prompt = assembleReflectionPrompt(deps.promptsDir, body, buildGroundingList(groundingNodes, sitNodes), sourceClaims);
  const maxTokens = Math.max(4000, refs.length * 150 + 3000);
  const first = await runReflectionAttempt(context, prompt, maxTokens, refs, keyClaims, 0.2);
  if (first.gotClaims || keyClaims.length === 0) return first.claims;
  return retryEmptyReflection(context, prompt, maxTokens, refs, keyClaims);
}

async function generateEssayDraft(
  context: VoiceGenerationContext,
  groundingNodes: ScoredPovNode[],
  sitNodes: ScoredSituationNode[],
  temperature: number,
): Promise<{ parsed: EssayResponse; body: string }> {
  const { pov, request, deps, voiced, sourceBrief, stages, maxTokens, targetWords, band } = context;
  const { system, user } = loadAndAssemblePrompt(deps.promptsDir, {
    topic: request.topic,
    params: request.params,
    pov,
    povLabel: voiceName(voiced),
    voiceBlock: buildVoiceBlock(voiced.soul),
    groundingNodes: formatGroundingNodes(groundingNodes),
    situations: formatSituationNodes(sitNodes),
    sourceMaterial: request.sourceMaterial ?? '(no external source supplied — argue from the topic and general knowledge)',
    sourceBrief,
    outletGuidance: band.guidance,
    targetWords,
    style: band.style,
  });
  const rawText = await callStage('generation', `${system}\n\n---\n\n${user}`, {
    maxTokens, temperature, responseSchema: ESSAY_SCHEMA as Record<string, unknown>, signal: request.signal,
  }, stages, request, deps);
  if (!rawText.trim()) throw new Error(`Voice generation returned empty response (pov=${pov})`);
  try {
    const parsed = JSON.parse(stripCodeFences(rawText)) as EssayResponse;
    return { parsed, body: parsed.body_markdown ?? '' };
  } catch (err) {
    throw new Error(`Voice generation returned invalid JSON (pov=${pov}): ${String(err)}`);
  }
}

function recordClaimsExtraction(context: VoiceGenerationContext, claims: { text: string; paragraph: number }[] | undefined, refs: OpEdGroundingRef[]): void {
  const { pov, request, deps } = context;
  const documentClaimsRefs = refs.filter(ref => ref.document_claims?.length).length;
  deps.recorder?.record({
    type: 'system.info', component: 'opedGenerate', level: 'info',
    message: `Op-ed claims extracted for pov=${pov} set=${request.set_id}: claims=${claims?.length ?? 0} document_claims_refs=${documentClaimsRefs}`,
    data: { pov, set_id: request.set_id, claims_extracted: claims?.length ?? 0, document_claims_refs: documentClaimsRefs },
  });
}

function checkFabricatedLede(context: VoiceGenerationContext, body: string): boolean {
  const { pov, request, deps } = context;
  const fabricated = !request.params.newsHook?.trim() && FABRICATED_LEDE_GUARD.test(body.slice(0, 500));
  if (fabricated) {
    deps.recorder?.record({ type: 'system.error', component: 'opedGenerate', level: 'warn', message: `FABRICATED_LEDE_GUARD matched for pov=${pov} set=${request.set_id} — empty-hook lede may contain invented dated event` });
  }
  return fabricated;
}

function buildVoiceMember(
  context: VoiceGenerationContext,
  parsed: EssayResponse,
  body: string,
  grounding: OpEdGroundingRef[],
  claims: { text: string; paragraph: number }[] | undefined,
  editingMeta: EditingMeta | undefined,
  coherenceMeta: CoherenceMeta | undefined,
  fabricatedLede: boolean,
): OpEdMember {
  const { pov, voiced, stages } = context;
  return {
    pov,
    status: 'complete',
    headline: parsed.headline ?? '',
    subtitle: parsed.subtitle ?? '',
    body,
    byline: bylineFor(voiced),
    disclosure: disclosureFor(voiced),
    rhetorical_meta: parsed.rhetorical_meta ?? '',
    wordCount: body.trim() ? body.trim().split(/\s+/).length : 0,
    grounding,
    ...(claims && { claims }),
    ...(fabricatedLede && { fabricated_lede: true as const }),
    ...(editingMeta && { editing_meta: editingMeta }),
    ...(coherenceMeta && { coherence_meta: coherenceMeta }),
    soul: voiced.provenance,
    stages,
  };
}

async function runVoiceGeneration(
  pov: PovKey,
  groundingNodes: ScoredPovNode[],
  sitNodes: ScoredSituationNode[],
  request: GenerateOpEdRequest,
  deps: OpEdGeneratorDeps,
  sourceBrief: SourceBrief | undefined,
  /** The soul voicing this member: the tag soul for the tagged member, the base soul otherwise (voiceFor). */
  voiced: VoiceSoul,
  /** Owned by the caller so the calls made before a throw survive onto the failed member (t/171). */
  stages: OpEdStage[],
  /** params.temperature resolved (t/203); the generation call only. */
  temperature: number,
): Promise<OpEdMember> {
  const band = resolveOutletBand(request.params.outlet);
  const readTargets = band.readability ?? DEFAULT_READABILITY_TARGETS;
  const targetWords = request.params.wordCount > 0 ? request.params.wordCount : band.words;
  const maxTokens = Math.ceil(targetWords * 3) + 5000;
  const context: VoiceGenerationContext = { pov, request, deps, voiced, sourceBrief, stages, maxTokens, targetWords, band, readTargets };
  const { parsed, body } = await generateEssayDraft(context, groundingNodes, sitNodes, temperature);

  const coherence = await runCoherencePass(context, body);
  let finalBody = coherence.body;
  const coherenceMeta = coherence.meta;

  const readability = await runReadabilityPass(context, body, finalBody);
  finalBody = readability.body;
  const editingMeta = readability.meta;

  const allGroundingRefs = buildInitialGroundingRefs(pov, groundingNodes, sitNodes);
  const reflClaims = await runGroundingReflection(context, finalBody, groundingNodes, sitNodes, allGroundingRefs);
  recordClaimsExtraction(context, reflClaims, allGroundingRefs);
  const fabricatedLede = checkFabricatedLede(context, finalBody);
  return buildVoiceMember(context, parsed, finalBody, allGroundingRefs, reflClaims, editingMeta, coherenceMeta, fabricatedLede);
}

/** Step 1 of a set: per-camp BDI grounding plus shared situations, under the request's tuning (t/203). */
async function selectSetGrounding(
  request: GenerateOpEdRequest, tuning: OpEdTuning, tagPlan: OpEdTagPlan | undefined, deps: OpEdGeneratorDeps,
): Promise<{ groundingByPov: Map<PovKey, ScoredPovNode[]>; appliedByPov: Map<PovKey, AppliedTag | undefined>; sitNodes: ScoredSituationNode[]; nodeCount: number }> {
  const taxonomy = loadTaxonomy(deps.repoRoot);
  const queryParts = [request.topic, request.params.newsHook, request.params.thesis].filter(Boolean);
  const embed = deps.embedQuery ?? computeEmbedding; // t/541: the host's embed when provided
  const vec = await embed(queryParts.join('. '));
  const scores = scoreNodeRelevance(vec, taxonomy.embeddings);
  const groundingByPov = new Map<PovKey, ScoredPovNode[]>();
  const appliedByPov = new Map<PovKey, AppliedTag | undefined>();
  for (const pov of request.povs) {
    const { grounding, applied } = selectCampGrounding(pov, taxonomy[pov]?.nodes ?? [], scores, tagPlan, deps, tuning.maxGroundingNodes);
    groundingByPov.set(pov, grounding);
    appliedByPov.set(pov, applied);
  }
  const max = tuning.maxSituations;
  const sitNodes = selectRelevantSituationNodes(taxonomy.situations?.nodes ?? [], scores, undefined, Math.min(1, max), max).slice(0, max);
  // Count distinct grounding elements across the whole set (per-POV BDI node ids
  // are disjoint by camp; situations counted once) — a truthful set-level total.
  const distinctBdi = new Set<string>();
  for (const nodes of groundingByPov.values()) {
    for (const { node } of nodes) distinctBdi.add(node.id);
  }
  return { groundingByPov, appliedByPov, sitNodes, nodeCount: distinctBdi.size + sitNodes.length };
}

async function generateSourceBrief(request: GenerateOpEdRequest, deps: OpEdGeneratorDeps, stages: OpEdStage[]): Promise<{ sourceBrief?: SourceBrief; event?: OpEdProgressEvent }> {
  if (!request.sourceMaterial) return {};
  try {
    const prompt = assembleSourceBriefPrompt(deps.promptsDir, request.sourceMaterial);
    const raw = await callStage('source-brief', prompt, { maxTokens: 2000, temperature: 0.1, responseSchema: SOURCE_BRIEF_SCHEMA as Record<string, unknown>, signal: request.signal }, stages, request, deps);
    const parsed = JSON.parse(stripCodeFences(raw)) as SourceBrief;
    if (parsed.readable === false) {
      deps.recorder?.record({ type: 'system.error', component: 'oped-generate', level: 'warn', message: 'Op-ed source brief marked unreadable — generating from topic only despite a supplied source' });
      return { event: { type: 'source_brief_done', keyClaimsCount: 0 } };
    }
    return { sourceBrief: parsed, event: { type: 'source_brief_done', keyClaimsCount: parsed.key_claims?.length ?? 0 } };
  } catch (err) {
    return { event: { type: 'source_brief_failed', error: String(err) } };
  }
}

interface VoiceQueueContext {
  request: GenerateOpEdRequest;
  deps: OpEdGeneratorDeps;
  tagPlan?: OpEdTagPlan;
  tuning: OpEdTuning;
  sourceBrief?: SourceBrief;
  groundingByPov: Map<PovKey, ScoredPovNode[]>;
  appliedByPov: Map<PovKey, AppliedTag | undefined>;
  sitNodes: ScoredSituationNode[];
  setStages: OpEdStage[];
}

function emptyVoiceMember(pov: PovKey, status: 'cancelled' | 'failed', stages?: OpEdStage[]): OpEdMember {
  return { pov, status, headline: '', subtitle: '', body: '', byline: '', disclosure: '', rhetorical_meta: '', wordCount: 0, grounding: [], ...(stages && stages.length > 0 && { stages }) };
}

async function runQueuedVoice(pov: PovKey, context: VoiceQueueContext, members: { pov: PovKey; member: OpEdMember }[], enqueue: (event: OpEdProgressEvent) => void): Promise<void> {
  const { request, deps, tagPlan, tuning, sourceBrief, groundingByPov, appliedByPov, sitNodes, setStages } = context;
  if (request.signal?.aborted) {
    members.push({ pov, member: emptyVoiceMember(pov, 'cancelled') });
    enqueue({ type: 'voice_cancelled', pov });
    return;
  }
  enqueue({ type: 'voice_start', pov });
  const stages = setStages.map(stage => ({ ...stage }));
  try {
    const member = withAppliedTag(
      await runVoiceGeneration(pov, groundingByPov.get(pov) ?? [], sitNodes, request, deps, sourceBrief, voiceFor(pov, tagPlan, deps), stages, tuning.temperature),
      appliedByPov.get(pov),
    );
    members.push({ pov, member });
    enqueue({ type: 'voice_complete', pov, member });
  } catch (err) {
    const cancelled = request.signal?.aborted;
    members.push({ pov, member: emptyVoiceMember(pov, cancelled ? 'cancelled' : 'failed', stages) });
    if (cancelled) enqueue({ type: 'voice_cancelled', pov });
    else {
      const code = (err as { code?: unknown } | null)?.code;
      enqueue({ type: 'voice_failed', pov, error: String(err), ...(typeof code === 'string' && { code }) });
    }
  }
}

async function* runVoiceQueue(context: VoiceQueueContext): AsyncGenerator<OpEdProgressEvent, OpEdMember[]> {
  const { request } = context;
  const queue: OpEdProgressEvent[] = [];
  let wakeResolve: (() => void) | null = null;
  let remaining = request.povs.length;
  const members: { pov: PovKey; member: OpEdMember }[] = [];
  const enqueue = (event: OpEdProgressEvent): void => {
    queue.push(event);
    const resolve = wakeResolve;
    wakeResolve = null;
    resolve?.();
  };
  void (async () => {
    for (const pov of request.povs) {
      await runQueuedVoice(pov, context, members, enqueue);
      remaining--;
      const resolve = wakeResolve as (() => void) | null;
      wakeResolve = null;
      resolve?.();
    }
  })();
  while (remaining > 0 || queue.length > 0) {
    while (queue.length > 0) yield queue.shift()!;
    if (remaining > 0 && queue.length === 0) await new Promise<void>(resolve => { wakeResolve = resolve; });
  }
  const memberMap = new Map(members.map(({ pov, member }) => [pov, member]));
  return request.povs.map(pov => memberMap.get(pov)!).filter(Boolean);
}

function resolveSourceMode(request: GenerateOpEdRequest): 'document' | 'url' | 'topic' {
  if (request.sourceMaterial && request.sourceName) return 'document';
  if (request.sourceMaterial) return 'url';
  return 'topic';
}

function sourceMetadata(request: GenerateOpEdRequest, sourceBrief: SourceBrief | undefined, isUrlMode: boolean, isDocumentMode: boolean) {
  return {
    ...(isUrlMode && request.sourceUrl ? { source_url: request.sourceUrl } : {}),
    ...(isDocumentMode && request.sourceName ? { source_name: request.sourceName } : {}),
    ...(isUrlMode ? { source_key_claims_count: sourceBrief?.key_claims?.length ?? 0 } : {}),
  };
}

function sourceProvenance(request: GenerateOpEdRequest, sourceBrief: SourceBrief | undefined) {
  const isUrlMode = Boolean(request.sourceMaterial && !request.sourceName);
  const isDocumentMode = Boolean(request.sourceMaterial && request.sourceName);
  return {
    source_mode: resolveSourceMode(request),
    ...sourceMetadata(request, sourceBrief, isUrlMode, isDocumentMode),
  };
}

function assembleOpEdSet(request: GenerateOpEdRequest, tuning: OpEdTuning, sourceBrief: SourceBrief | undefined, members: OpEdMember[]): OpEdSet {
  return {
    schema_version: 1,
    set_id: request.set_id,
    topic: request.topic,
    params: { ...request.params, ...tuning },
    created_at: new Date().toISOString(),
    opeds: members,
    ...sourceProvenance(request, sourceBrief),
  };
}

// ── Main exported generator ───────────────────────────────────────────────────

/**
 * Generate a multi-voice op-ed set, yielding progress events.
 * Voices run SEQUENTIALLY (one at a time) to bound peak memory (t/2719) — grounding
 * failure degrades to voice-only rather than throwing. Signal is threaded into every AI call.
 * Always yields `{ type: 'complete', set }` last — set.opeds carries all
 * members including failed/cancelled (partial-set contract, e/91#2 cond. 1).
 */
export async function* generateOpEdSet(
  request: GenerateOpEdRequest,
  deps: OpEdGeneratorDeps,
): AsyncGenerator<OpEdProgressEvent> {
  // ── Tag pre-flight (t/3960): refuse BEFORE any generation, so a bad or thin tag never yields a partial
  // set. Throws ActionableError; an untagged request gets undefined and runs exactly as before.
  const tagPlan = preflightOpEdTag(request, deps);
  const tuning = resolveOpEdTuning(request.params, deps);
  // What the tag did, per camp (only the tagged camp gets an entry). Absent if grounding failed before the
  // filter ran: that member then carries the tag soul (member.soul) but no applied filter, by omission.
  let appliedByPov = new Map<PovKey, AppliedTag | undefined>();

  // ── Step 0: source-brief comprehension (when URL source present) ─────────
  // Extracts structured SourceBrief (thesis/author/stance/key_claims) from raw
  // markdown so {{SOURCE_AUTHOR/THESIS/STANCE/RECOMMENDATIONS/KEY_CLAIMS}} are
  // populated in the generation prompt. Non-fatal — falls through with undefined
  // so voices still generate from raw {{SOURCE_MATERIAL}} text on failure.
  const setStages: OpEdStage[] = [];
  const briefResult = await generateSourceBrief(request, deps, setStages);
  const sourceBrief = briefResult.sourceBrief;
  if (briefResult.event) yield briefResult.event;

  // ── Step 1: grounding ─────────────────────────────────────────────────────
  // BDI grounding is selected PER POV — the taxonomy is camp-partitioned
  // (`taxonomy[pov].nodes`, ids `{pov}-{category}-{NNN}`), so a camp's grounding IS
  // its own belief/desire/intention nodes. Selecting once from `povs[0]` grounded
  // every voice in the first camp's nodes, making all voices display identical
  // grounding tables (a Safetyist essay grounded in `acc-*` nodes). Situations are
  // camp-agnostic, so `sitNodes` is legitimately selected once and shared.
  let groundingByPov = new Map<PovKey, ScoredPovNode[]>();
  let sitNodes: ScoredSituationNode[] = [];

  // params.voiceOnly (t/203): no taxonomy load, no embedding; every voice argues from its soul alone.
  if (!tuning.voiceOnly) {
    try {
      const g = await selectSetGrounding(request, tuning, tagPlan, deps);
      ({ groundingByPov, appliedByPov, sitNodes } = g);
      yield { type: 'grounding_done', nodeCount: g.nodeCount };
    } catch (err) {
      yield { type: 'grounding_failed', error: String(err) };
      // continue voice-only
    }
  }

  const orderedMembers = yield* runVoiceQueue({ request, deps, tagPlan, tuning, sourceBrief, groundingByPov, appliedByPov, sitNodes, setStages });

  const set = assembleOpEdSet(request, tuning, sourceBrief, orderedMembers);

  yield { type: 'complete', set };
}
