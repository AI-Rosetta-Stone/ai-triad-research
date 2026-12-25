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
import type { ScoredPovNode, ScoredSituationNode } from '../debate/taxonomyRelevance.js';
import { scoreNodeRelevance, selectRelevantNodes, selectRelevantSituationNodes } from '../debate/taxonomyRelevance.js';
import { loadTaxonomy } from '../debate/taxonomyLoader.js';
import { loadOpEdGrounding, otherTopic } from './opedTopic.js';
import { loadPackVoices } from './packVoices.js';
import type { TopicContext } from '../topic/context.js';
import { computeEmbedding } from '../embeddings/onnxEmbedding.js';
import type { OpEdMember, OpEdParams, OpEdSet, OpEdStage } from './types.js';
import { resolveOutletBand } from './outletBands.js';
import { loadAndAssemblePrompt, type SourceBrief } from './promptLoader.js';
import { DEFAULT_READABILITY_TARGETS } from './readabilityMeasure.js';
import {
  callStage,
  parseEssayResponse,
  fetchSourceBrief,
  runCoherencePass,
  runReadabilityPass,
  buildGroundingRefs,
  runReflectionPass,
  recordClaimsExtracted,
  flagFabricatedLede,
  composeMember,
  type VoicePassContext,
  type VoiceSoul,
  type SoulDoc,
} from './generatePasses.js';
// t/2654: OPED_STAGE_TEXT_CAP keeps its home export path (stagesCapture.test.ts imports it from here).
export { OPED_STAGE_TEXT_CAP } from './generatePasses.js';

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
  /** t/3272: the open topic. Absent means the built-in AI topic. */
  topic?: TopicContext;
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

// ── Soul doc helpers (t/2654: SoulVoice/SoulDoc/VoiceSoul and the byline/disclosure
// formatters now live in generatePasses.ts; the shapes are imported as types above) ──

/** "Skeptic" for an untagged member; "Skeptic (Critical wing)" for the tagged one. */
function voiceName(v: VoiceSoul): string {
  return v.wing ? `${v.label} (${v.wing} wing)` : v.label;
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
  // Tags are registered for the AI camps only (t/3272).
  if (otherTopic(deps.topic)) throw tagRefusal(`Topic "${deps.topic!.id}" has no tagged wings`, ['Omit tagSelection.']);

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
function voiceFor(pov: PovKey, plan: OpEdTagPlan | undefined, packVoices: ReadonlyMap<string, VoiceSoul> | undefined): VoiceSoul {
  // Another topic speaks only from its own personas (t/3272); a camp it does not have was refused with the request.
  if (packVoices) {
    const voice = packVoices.get(pov);
    if (!voice) throw new ActionableError({ goal: 'Generate an op-ed set', problem: `"${pov}" is not a camp of the open topic`, location: 'lib/oped/generate.ts voiceFor', nextSteps: ['Choose a camp of the open topic.'] });
    return voice;
  }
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
  maxNodes: number, campPrefixes: Record<string, string>,
): { grounding: ScoredPovNode[]; applied?: AppliedTag } {
  const tagged = plan && pov === plan.selection.pov ? applyOpEdTag(plan, scores) : undefined;
  if (tagged) {
    warnScopeNarrowing(tagged.applied, deps);
    warnUnembeddedTagged(tagged.applied, tagged.unembedded, deps);
  }
  const grounding = selectRelevantNodes(
    tagged?.nodes ?? campNodes,
    tagged?.scores ?? scores,
    { campPrefixes }, // default threshold; the topic's camps (t/3272)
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

// ── Essay response schema (t/2654: source-brief/reflection/edit schemas moved to generatePasses.ts) ──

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
  const soul = voiced.soul;
  const band = resolveOutletBand(request.params.outlet);
  const readTargets = band.readability ?? DEFAULT_READABILITY_TARGETS;
  const targetWords = request.params.wordCount > 0 ? request.params.wordCount : band.words;
  const maxTokens = Math.ceil(targetWords * 3) + 5000;

  const { system, user } = loadAndAssemblePrompt(deps.promptsDir, {
    topic: request.topic,
    params: request.params,
    pov,
    povLabel: voiceName(voiced),
    voiceBlock: buildVoiceBlock(soul),
    groundingNodes: formatGroundingNodes(groundingNodes),
    situations: formatSituationNodes(sitNodes),
    sourceMaterial: request.sourceMaterial ?? '(no external source supplied — argue from the topic and general knowledge)',
    sourceBrief,
    outletGuidance: band.guidance,
    targetWords,
    style: band.style,
    topicContext: deps.topic,
  });

  // Prepend system to prompt — generateText has no separate system channel;
  // adapters that support adapter.generate() can be wired later for native system messages.
  const fullPrompt = `${system}\n\n---\n\n${user}`;
  const rawText = await callStage('generation', fullPrompt, {
    maxTokens,
    temperature,
    responseSchema: ESSAY_SCHEMA as Record<string, unknown>,
    signal: request.signal,
  }, stages, request, deps);

  const parsed = parseEssayResponse(rawText, pov);
  const body = parsed.body_markdown ?? '';

  // ── Logical-coherence pass (t/3826) ──────────────────────────────────────
  // Judge checks for internal contradiction (thesis⇄solution, mechanism⇄scope,
  // co-asserted tension). Runs BEFORE readability so the final body is coherent
  // before prose cleanup. Non-fatal: any throw → original body + recorder.warn.
  //
  // SURVIVING VECTOR: coherence is verified pre-readability only — a readability
  // rewrite can reintroduce a removed contradiction. Accepted gap per t/3826.
  const ctx: VoicePassContext = { pov, request, deps, stages, soul, maxTokens };
  const coherence = await runCoherencePass(ctx, body);

  const readability = await runReadabilityPass(ctx, coherence.body, readTargets, band.style);
  const finalBody = readability.body;

  const actualWordCount = finalBody.trim() ? finalBody.trim().split(/\s+/).length : 0;

  const allGroundingRefs = buildGroundingRefs(pov, groundingNodes, sitNodes);

  const reflection = await runReflectionPass(ctx, finalBody, groundingNodes, sitNodes, allGroundingRefs, sourceBrief);

  recordClaimsExtracted(ctx, reflection.reflClaims, allGroundingRefs);
  const fabricatedLede = flagFabricatedLede(ctx, finalBody);

  return composeMember({
    pov,
    parsed,
    body: finalBody,
    voiced,
    actualWordCount,
    grounding: allGroundingRefs,
    reflClaims: reflection.reflClaims,
    fabricatedLede,
    editingMeta: readability.meta,
    coherenceMeta: coherence.meta,
    stages,
  });
}

/** Step 1 of a set: per-camp BDI grounding plus shared situations, under the request's tuning (t/203). */
async function selectSetGrounding(
  request: GenerateOpEdRequest, tuning: OpEdTuning, tagPlan: OpEdTagPlan | undefined, deps: OpEdGeneratorDeps,
): Promise<{ groundingByPov: Map<PovKey, ScoredPovNode[]>; appliedByPov: Map<PovKey, AppliedTag | undefined>; sitNodes: ScoredSituationNode[]; nodeCount: number }> {
  const source = loadOpEdGrounding(deps.topic, () => loadTaxonomy(deps.repoRoot));
  const queryParts = [request.topic, request.params.newsHook, request.params.thesis].filter(Boolean);
  const embed = deps.embedQuery ?? computeEmbedding; // t/541: the host's embed when provided
  const vec = await embed(queryParts.join('. '));
  const scores = scoreNodeRelevance(vec, source.embeddings);
  const groundingByPov = new Map<PovKey, ScoredPovNode[]>();
  const appliedByPov = new Map<PovKey, AppliedTag | undefined>();
  for (const pov of request.povs) {
    const { grounding, applied } = selectCampGrounding(pov, source.campNodes(pov), scores, tagPlan, deps, tuning.maxGroundingNodes, source.campPrefixes);
    groundingByPov.set(pov, grounding);
    appliedByPov.set(pov, applied);
  }
  const max = tuning.maxSituations;
  const sitNodes = selectRelevantSituationNodes(source.situations, scores, undefined, Math.min(1, max), max).slice(0, max);
  // Count distinct grounding elements across the whole set (per-POV BDI node ids
  // are disjoint by camp; situations counted once) — a truthful set-level total.
  const distinctBdi = new Set<string>();
  for (const nodes of groundingByPov.values()) {
    for (const { node } of nodes) distinctBdi.add(node.id);
  }
  return { groundingByPov, appliedByPov, sitNodes, nodeCount: distinctBdi.size + sitNodes.length };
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
  // Another topic's voices are read before anything is generated (t/3272): a missing persona refuses the whole set.
  const pack = otherTopic(deps.topic);
  const packVoices = pack ? loadPackVoices(pack) : undefined;
  const tuning = resolveOpEdTuning(request.params, deps);
  // What the tag did, per camp (only the tagged camp gets an entry). Absent if grounding failed before the
  // filter ran: that member then carries the tag soul (member.soul) but no applied filter, by omission.
  let appliedByPov = new Map<PovKey, AppliedTag | undefined>();

  // ── Step 0: source-brief comprehension (when URL source present) ─────────
  // Extracts structured SourceBrief (thesis/author/stance/key_claims) from raw
  // markdown so {{SOURCE_AUTHOR/THESIS/STANCE/RECOMMENDATIONS/KEY_CLAIMS}} are
  // populated in the generation prompt. Non-fatal — falls through with undefined
  // so voices still generate from raw {{SOURCE_MATERIAL}} text on failure.
  let sourceBrief: SourceBrief | undefined;
  // The set-level call (the source brief), copied into each member's stages as entry 0 (t/171).
  const setStages: OpEdStage[] = [];
  if (request.sourceMaterial) {
    try {
      sourceBrief = await fetchSourceBrief(request.sourceMaterial, request, deps, setStages);
      // keyClaimsCount surfaces the comprehension result in-stream (t/2898) — 0 when
      // the brief was unreadable/absent so the handler sees "source present, 0 claims".
      yield { type: 'source_brief_done', keyClaimsCount: sourceBrief?.key_claims?.length ?? 0 };
    } catch (err) {
      yield { type: 'source_brief_failed', error: String(err) };
    }
  }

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

  // ── Step 2: sequential voice generation (memory-bounded, t/2719) ──────────
  const members: { pov: PovKey; member: OpEdMember }[] = [];
  for await (const ev of runSequentialVoices({
    request, deps, setStages, tuning, tagPlan, packVoices, appliedByPov, groundingByPov, sitNodes, sourceBrief,
  }, members)) {
    yield ev;
  }

  // ── Step 3: assemble set (preserve request.povs order) ───────────────────
  yield { type: 'complete', set: buildOpEdSet(request, tuning, members, sourceBrief) };
}

/** Everything the voice runner needs from the set-level scope (t/2654). */
interface VoiceRunContext {
  request: GenerateOpEdRequest;
  deps: OpEdGeneratorDeps;
  setStages: OpEdStage[];
  tuning: OpEdTuning;
  tagPlan: OpEdTagPlan | undefined;
  packVoices: ReadonlyMap<string, VoiceSoul> | undefined;
  appliedByPov: Map<PovKey, AppliedTag | undefined>;
  groundingByPov: Map<PovKey, ScoredPovNode[]>;
  sitNodes: ScoredSituationNode[];
  sourceBrief: SourceBrief | undefined;
}

/**
 * t/2719: run voices SEQUENTIALLY (concurrency 1), not Promise.all. Parallel fan-out
 * kept every voice's AI response + JSON.parse resident at once which, on top of the
 * in-process ONNX model + embeddings + taxonomy, OOM-crashed the Node process mid-stream
 * (a single create took the whole server down). Sequential caps peak at one voice; the
 * queue/drain loop below still streams per-voice progress in order.
 */
async function* runSequentialVoices(
  ctx: VoiceRunContext,
  members: { pov: PovKey; member: OpEdMember }[],
): AsyncGenerator<OpEdProgressEvent> {
  const queue: OpEdProgressEvent[] = [];
  let wakeResolve: (() => void) | null = null;
  let remaining = ctx.request.povs.length;

  function enqueue(ev: OpEdProgressEvent): void {
    queue.push(ev);
    const r = wakeResolve;
    wakeResolve = null;
    r?.();
  }

  async function runVoice(pov: PovKey): Promise<void> {
    if (ctx.request.signal?.aborted) {
      members.push({ pov, member: cancelledMember(pov) });
      enqueue({ type: 'voice_cancelled', pov });
    } else {
      enqueue({ type: 'voice_start', pov });
      const stages: OpEdStage[] = ctx.setStages.map(s => ({ ...s }));
      try {
        const member = withAppliedTag(
          await runVoiceGeneration(pov, ctx.groundingByPov.get(pov) ?? [], ctx.sitNodes, ctx.request, ctx.deps, ctx.sourceBrief, voiceFor(pov, ctx.tagPlan, ctx.packVoices), stages, ctx.tuning.temperature),
          ctx.appliedByPov.get(pov),
        );
        members.push({ pov, member });
        enqueue({ type: 'voice_complete', pov, member });
      } catch (err) {
        recordVoiceFailure(ctx, pov, err, stages, members, enqueue);
      }
    }
    remaining--;
    const r = wakeResolve;
    wakeResolve = null;
    r?.();
  }

  void (async () => { for (const pov of ctx.request.povs) await runVoice(pov); })();

  while (remaining > 0 || queue.length > 0) {
    while (queue.length > 0) {
      yield queue.shift()!;
    }
    if (remaining > 0 && queue.length === 0) {
      await new Promise<void>(r => { wakeResolve = r; });
    }
  }
}

/** The placeholder member pushed when a voice never ran because the set was already cancelled. */
function cancelledMember(pov: PovKey): OpEdMember {
  return { pov, status: 'cancelled', headline: '', subtitle: '', body: '', byline: '', disclosure: '', rhetorical_meta: '', wordCount: 0, grounding: [] };
}

/** The placeholder member pushed when a voice threw. `cancelled` distinguishes a set-level
 *  abort (voice_cancelled) from a genuine failure (voice_failed). */
function failedMember(pov: PovKey, cancelled: boolean | undefined, stages: OpEdStage[]): OpEdMember {
  return { pov, status: cancelled ? 'cancelled' : 'failed', headline: '', subtitle: '', body: '', byline: '', disclosure: '', rhetorical_meta: '', wordCount: 0, grounding: [], ...(stages.length > 0 && { stages }) };
}

/** Records a failed voice: the member placeholder, then voice_cancelled on abort or
 *  voice_failed otherwise. t/668: voice_failed carries the error's stable code
 *  (e.g. FREE_POOL_EXHAUSTED) so the client maps on a code, not text. */
function recordVoiceFailure(
  ctx: VoiceRunContext,
  pov: PovKey,
  err: unknown,
  stages: OpEdStage[],
  members: { pov: PovKey; member: OpEdMember }[],
  enqueue: (ev: OpEdProgressEvent) => void,
): void {
  const cancelled = ctx.request.signal?.aborted;
  members.push({ pov, member: failedMember(pov, cancelled, stages) });
  if (cancelled) {
    enqueue({ type: 'voice_cancelled', pov });
  } else {
    const code = (err as { code?: unknown } | null)?.code;
    enqueue({ type: 'voice_failed', pov, error: String(err), ...(typeof code === 'string' && { code }) });
  }
}

/** Step 3: assemble the persisted set, preserving request.povs order (t/2654). */
function buildOpEdSet(
  request: GenerateOpEdRequest,
  tuning: OpEdTuning,
  members: { pov: PovKey; member: OpEdMember }[],
  sourceBrief: SourceBrief | undefined,
): OpEdSet {
  const memberMap = new Map(members.map(({ pov, member }) => [pov, member]));
  const orderedMembers = request.povs.map(pov => memberMap.get(pov)!).filter(Boolean);
  return {
    schema_version: 1,
    set_id: request.set_id,
    topic: request.topic,
    params: { ...request.params, ...tuning }, // the tuning actually used, defaults included (t/203)
    created_at: new Date().toISOString(),
    opeds: orderedMembers,
    ...sourceProvenanceFields(request, sourceBrief),
  };
}

// Source provenance (t/2897/t/2898): source_mode is ALWAYS set on new sets so a
// topic run (a URL pasted into the topic box → no source fetched → no claims) is
// distinguishable from the file alone. url mode also carries the fetched URL and the
// comprehension-pass claim count (0 = brief failed/unreadable/empty). document mode
// carries the file name (without path) from extractDocumentText. Split one fact per
// helper so each stays at McCabe complexity ≤ 10 (t/2654).

/** 'document' when a named file was supplied, 'url' when unnamed material was, else 'topic'. */
function sourceModeFor(request: GenerateOpEdRequest): 'document' | 'url' | 'topic' {
  if (request.sourceMaterial && request.sourceName) return 'document';
  if (request.sourceMaterial) return 'url';
  return 'topic';
}

/** url mode carries the fetched URL; document mode never does. */
function sourceUrlField(request: GenerateOpEdRequest): Partial<OpEdSet> {
  return request.sourceMaterial && !request.sourceName && request.sourceUrl
    ? { source_url: request.sourceUrl }
    : {};
}

/** document mode carries the source file name (without path). */
function sourceNameField(request: GenerateOpEdRequest): Partial<OpEdSet> {
  return request.sourceMaterial && request.sourceName ? { source_name: request.sourceName } : {};
}

/** url mode carries the comprehension-pass claim count (0 = brief failed/unreadable/empty). */
function sourceClaimsField(request: GenerateOpEdRequest, sourceBrief: SourceBrief | undefined): Partial<OpEdSet> {
  return request.sourceMaterial && !request.sourceName
    ? { source_key_claims_count: sourceBrief?.key_claims?.length ?? 0 }
    : {};
}

function sourceProvenanceFields(request: GenerateOpEdRequest, sourceBrief: SourceBrief | undefined): Partial<OpEdSet> {
  return {
    source_mode: sourceModeFor(request),
    ...sourceUrlField(request),
    ...sourceNameField(request),
    ...sourceClaimsField(request, sourceBrief),
  };
}
