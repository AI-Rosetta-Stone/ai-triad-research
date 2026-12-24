// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Grounding envelope builder for the inquiry pipeline (t/3577).
// Anchors an inquiry to the most relevant situation node and attaches the top-N
// POV nodes per camp by embedding similarity.

import type { GroundingEnvelope, NodeRef, SituationRef, Camp, AppliedTag, TagSelection } from '../inquiry/index.js';
import type { PovNode, SituationNode } from './taxonomyTypes.js';
import type { NodeEmbeddingMap } from './relevanceSelection.js';
import { applyTagSelection, checkTagScope } from './relevanceSelection.js';
import { TAG_BOOST_INCREMENT, TAG_SCOPE_MINIMUM_NODES } from './debateConfig.js';
import { cosineSimilarity } from '../embeddings/similarity.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { ActionableError } from './errors.js';
import { inquiryCampSet, AI_SHARED_CAMP } from '../inquiry/topicSchemas.js';
import { isBuiltinTopic } from './seatInfo.js';
import type { CampSlice } from './campSlice.js';

function warn(message: string): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'inquiryGrounding', level: 'warn', message });
}

export interface GroundingTaxonomy {
  povNodes: PovNode[];
  situationNodes: SituationNode[];
  nodeEmbeddings: NodeEmbeddingMap;
}

export interface GroundingOptions {
  /** The camps of the topic the taxonomy belongs to (t/3110). Required, so a caller cannot ground another topic on the AI camps by leaving it out. */
  camps: CampSlice;
  /** Pin a specific situation as the anchor instead of deriving one by embedding. */
  situationId?: string;
  /** Maximum POV nodes to include per camp. Default: 3. */
  topNodesPerCamp?: number;
  /** Optional POV-scoped tag selection (t/3965). Filter/boost applies ONLY to the named POV's camp. */
  tagSelection?: TagSelection;
}

const DEFAULT_TOP_PER_CAMP = 3;

/** Top situation candidates returned on the envelope, anchor first (t/4592). */
const MAX_SITUATION_NODES = 3;

/** Raw cosine score below which a camp is flagged as low-coverage (t/4374, stipulated; see provenance register). */
const LOW_COVERAGE_THRESHOLD = 0.45;

/**
 * What an embedding's `pov` (or a tag's) may say, to the camp code an answer uses (t/4255, t/3110): each camp's key (the name embedding producers
 * write, e.g. "skeptic") and its id prefix ("skp"); for another topic its taxonomy file's stem too. `cc` / "cross-cutting" are the AI topic's alone.
 */
function povNameToCamp(camps: CampSlice): Readonly<Record<string, Camp>> {
  const builtin = isBuiltinTopic(camps);
  const names: [string, string][] = camps.camps.flatMap(c => [[c.key, c.prefix], [c.prefix, c.prefix], ...(builtin ? [] : [[c.fileStem, c.prefix] as [string, string]])] as [string, string][]);
  if (builtin) names.push([AI_SHARED_CAMP, AI_SHARED_CAMP], ['cross-cutting', AI_SHARED_CAMP]);
  return Object.fromEntries(names) as Record<string, Camp>;   // another topic's codes are its prefixes; `Camp` still names the AI ones (lib/inquiry)
}

function scoreEmbeddingsByCamp(
  nodeEmbeddings: NodeEmbeddingMap,
  nodeById: Map<string, PovNode>,
  questionVec: number[],
  warnFn: (msg: string) => void,
  campByName: Readonly<Record<string, Camp>>,
): Map<Camp, { score: number; node: PovNode }[]> {
  const byCamp = new Map<Camp, { score: number; node: PovNode }[]>();
  const warnedPovs = new Set<string>();
  for (const [nodeId, embedding] of Object.entries(nodeEmbeddings)) {
    const camp = campByName[embedding.pov];
    if (!camp) {
      if (!warnedPovs.has(embedding.pov)) {
        warnedPovs.add(embedding.pov);
        warnFn(`buildGroundingEnvelope: unknown embedding.pov "${embedding.pov}" — node "${nodeId}" skipped`);
      }
      continue;
    }
    const node = nodeById.get(nodeId);
    if (!node) continue;
    const vec = embedding.vector;
    if (!vec || vec.length === 0) continue;
    const score = cosineSimilarity(questionVec, vec);
    if (!byCamp.has(camp)) byCamp.set(camp, []);
    byCamp.get(camp)!.push({ score, node });
  }
  return byCamp;
}

/**
 * Build a GroundingEnvelope for an inquiry question.
 *
 * 1. Embeds the question (and situation descriptions if no situationId is pinned).
 * 2. Selects the anchor situation by cosine similarity (or uses the pinned id).
 * 3. Scores every POV node with a precomputed embedding against the question vector.
 * 4. Returns the top-N nodes per camp as NodeRef arrays.
 *
 * ADR-001: returns an empty-but-valid envelope on zero-hit / empty-corpus inputs.
 * Each fallback path logs a WARN via the flight recorder.
 * An empty envelope is valid at the grounding layer; it is fatal at the pipeline
 * layer (runInquiryPipeline) whenever an embedding corpus exists — an all-camps-empty
 * result with a non-empty embedding map is silent degradation, not graceful fallback.
 */
/** Compute per-camp coverage signal — best pre-boost cosine score and low-coverage flag (t/4374).
 *  Emits a WARN via the caller's warn callback when coverage is low but non-empty. */
function computeCampCoverage(
  camp: Camp,
  eligibleScoredEntries: { score: number }[],
  warn: (msg: string) => void,
): { bestRawScore: number; lowCoverage: boolean } {
  if (eligibleScoredEntries.length === 0) return { bestRawScore: 0, lowCoverage: true };
  const bestRawScore = Math.max(...eligibleScoredEntries.map(s => s.score));
  const lowCoverage = bestRawScore < LOW_COVERAGE_THRESHOLD;
  if (lowCoverage) {
    warn(`buildGroundingEnvelope: camp '${camp}' low coverage — best raw score ${bestRawScore.toFixed(3)} (threshold ${LOW_COVERAGE_THRESHOLD})`);
  }
  return { bestRawScore, lowCoverage };
}
export async function buildGroundingEnvelope(
  question: string,
  taxonomy: GroundingTaxonomy,
  embed: (texts: string[]) => Promise<number[][]>,
  opts: GroundingOptions,
): Promise<{ envelope: GroundingEnvelope; appliedTag?: AppliedTag }> {
  const topN = opts.topNodesPerCamp ?? DEFAULT_TOP_PER_CAMP;

  if (taxonomy.povNodes.length === 0) {
    warn('buildGroundingEnvelope: empty povNodes corpus — returning empty envelope');
    return { envelope: { nodesByCamp: {} } };
  }

  // ── Embed question ────────────────────────────────────────────────────────
  let questionVectors: number[][];
  try {
    questionVectors = await embed([question]);
  } catch (err) {
    warn(`buildGroundingEnvelope: embed call failed (${String(err)}) — returning empty envelope`);
    return { envelope: { nodesByCamp: {} } };
  }

  const questionVec = questionVectors[0];
  if (!questionVec || questionVec.length === 0) {
    warn('buildGroundingEnvelope: embed returned empty vector for question — returning empty envelope');
    return { envelope: { nodesByCamp: {} } };
  }

  // ── Anchor situation + top situation candidates (t/4592) ──────────────────
  let anchorSituationId: string | undefined;
  let anchorSummary: string | undefined;
  let situationNodes: SituationRef[] | undefined;

  if (taxonomy.situationNodes.length === 0) {
    warn('buildGroundingEnvelope: no situationNodes in corpus — anchor omitted');
  } else {
    // Reuse precomputed vectors from corpus assembly — assembleNodeEmbeddings embeds the
    // full situationNodes list by id at build time, so taxonomy.nodeEmbeddings[s.id].vector
    // is always populated before this function runs. Nodes missing a vector are skipped
    // (same graceful behaviour as a failed embed call). Array#sort is stable (ES2019+), so a
    // tie keeps the corpus's original order — first occurrence wins.
    const situationScored: { score: number; node: SituationNode }[] = [];
    for (const s of taxonomy.situationNodes) {
      const vec = taxonomy.nodeEmbeddings[s.id]?.vector;
      if (!vec || vec.length === 0) continue;
      situationScored.push({ score: cosineSimilarity(questionVec, vec), node: s });
    }
    situationScored.sort((a, b) => b.score - a.score);

    let pinned: SituationNode | undefined;
    if (opts.situationId !== undefined) {
      pinned = taxonomy.situationNodes.find(s => s.id === opts.situationId);
      if (!pinned) {
        warn(`buildGroundingEnvelope: pinned situationId '${opts.situationId}' not found — deriving anchor from embeddings`);
      }
    }

    if (pinned) {
      anchorSituationId = pinned.id;
      anchorSummary = pinned.description;
      // Exclude the anchor by id (not object identity) — it may come from `taxonomy.situationNodes`
      // while `situationScored` entries reference the same nodes by reference, but comparing by id
      // is the correct invariant regardless of how the caller constructs its node list.
      const rest = situationScored.filter(s => s.node.id !== pinned!.id);
      situationNodes = [
        { nodeId: pinned.id, label: pinned.label },
        ...rest.slice(0, MAX_SITUATION_NODES - 1).map(s => ({ nodeId: s.node.id, label: s.node.label })),
      ];
    } else if (situationScored.length > 0) {
      anchorSituationId = situationScored[0].node.id;
      anchorSummary = situationScored[0].node.description || situationScored[0].node.label;
      situationNodes = situationScored.slice(0, MAX_SITUATION_NODES).map(s => ({ nodeId: s.node.id, label: s.node.label }));
    }
  }

  // ── Score POV nodes by camp ────────────────────────────────────────────────
  const nodeById = new Map(taxonomy.povNodes.map(n => [n.id, n]));
  const campByName = povNameToCamp(opts.camps);
  const byCamp = scoreEmbeddingsByCamp(taxonomy.nodeEmbeddings, nodeById, questionVec, warn, campByName);

  const nodesByCamp: Partial<Record<Camp, NodeRef[]>> = {};
  const campCoverage: Partial<Record<Camp, { bestRawScore: number; lowCoverage: boolean }>> = {};

  // Tag scoping uses the same normalization table (t/3965 / t/4255).
  const tagCamp = opts.tagSelection ? campByName[opts.tagSelection.pov] : undefined;
  let appliedTag: AppliedTag | undefined;

  // Pre-flight: refuse before the embedding loop so a tagged camp with no embeddings still refuses
  // (t/3965#13, t/4009). Floor counts only groundable nodes (tagged AND embedded).
  // Unembedded tagged nodes get a WARN — they exist but cannot be retrieved.
  if (opts.tagSelection && tagCamp) {
    const sel = opts.tagSelection;
    const taggedCampNodes = taxonomy.povNodes.filter(n => n.id.startsWith(`${tagCamp}-`));
    const embeddedIds = new Set(Object.keys(taxonomy.nodeEmbeddings));
    const scopeCheck = checkTagScope(taggedCampNodes, sel, embeddedIds);
    if (scopeCheck.unembeddedTaggedCount > 0) {
      warn(
        `buildGroundingEnvelope: ${scopeCheck.unembeddedTaggedCount} tagged node(s) for "${sel.tag}" in the ${sel.pov} camp have no embedding and cannot be grounded — run Update-TaxEmbeddings`,
      );
    }
    if (!scopeCheck.sufficient) {
      const taggedCount = taggedCampNodes.filter(n => (n.pov_tags ?? []).includes(sel.tag)).length;
      const groundableCount = scopeCheck.inScope.length;
      if (scopeCheck.reason === 'none-tagged') {
        throw new ActionableError({
          goal: `Ground Inquiry on ${sel.pov}/${sel.tag} in ${sel.mode} mode`,
          problem: taggedCount > 0
            ? `No groundable nodes for tag "${sel.tag}" in the ${sel.pov} camp: ${taggedCount} tagged but none have embeddings (${taggedCampNodes.length} camp nodes checked)`
            : `No nodes carry tag "${sel.tag}" in the ${sel.pov} camp (${taggedCampNodes.length} camp nodes checked)`,
          location: 'inquiryGrounding.ts › buildGroundingEnvelope',
          nextSteps: taggedCount > 0
            ? ['Run Update-TaxEmbeddings to add embeddings for the tagged nodes.']
            : [`Add pov_tags: ["${sel.tag}"] to at least one node under the ${sel.pov} POV.`],
        });
      } else {
        // reason === 'below-floor' (Scope only)
        throw new ActionableError({
          goal: `Ground Inquiry on ${sel.pov}/${sel.tag} in Scope mode`,
          problem: `Scope is too thin: ${groundableCount} groundable tagged nodes of ${taggedCampNodes.length} in the ${sel.pov} camp (${taggedCount} tagged, ${scopeCheck.unembeddedTaggedCount} without embeddings; minimum groundable: ${TAG_SCOPE_MINIMUM_NODES})`,
          location: 'inquiryGrounding.ts › buildGroundingEnvelope',
          nextSteps: [
            `Add pov_tags: ["${sel.tag}"] to at least ${TAG_SCOPE_MINIMUM_NODES} nodes under the ${sel.pov} POV, then run Update-TaxEmbeddings.`,
            'Or switch to Prioritize mode to boost tagged nodes without filtering the rest.',
          ],
        });
      }
    }
  }

  for (const [camp, scored] of byCamp.entries()) {
    let activeScoredEntries = scored;
    let eligibleScoredEntries = scored; // pre-boost eligible set for coverage signal (t/4374)

    if (opts.tagSelection && camp === tagCamp) {
      const sel = opts.tagSelection;
      const { filteredNodes, excludedCount, boostIds } = applyTagSelection(scored.map(s => s.node), sel);

      if (sel.mode === 'scope') {
        const filteredIds = new Set(filteredNodes.map(n => n.id));
        activeScoredEntries = scored.filter(s => filteredIds.has(s.node.id));
        eligibleScoredEntries = activeScoredEntries; // scope narrows the eligible set
        if (excludedCount > 0) {
          warn(`buildGroundingEnvelope: scope tag '${sel.tag}' on '${sel.pov}' excluded ${excludedCount} nodes not tagged ${sel.tag} from grounding`);
        }
        appliedTag = { pov: sel.pov, tag: sel.tag, mode: sel.mode, included: filteredNodes.length, excludedUntagged: excludedCount };
      } else {
        const boostSet = new Set(boostIds);
        activeScoredEntries = scored.map(s =>
          boostSet.has(s.node.id) ? { ...s, score: s.score + TAG_BOOST_INCREMENT } : s,
        );
        appliedTag = { pov: sel.pov, tag: sel.tag, mode: sel.mode, included: boostIds.length, excludedUntagged: 0 };
        // eligibleScoredEntries stays as scored — prioritize doesn't filter, uses unboosted scores
      }
    }

    campCoverage[camp] = computeCampCoverage(camp, eligibleScoredEntries, warn);


    activeScoredEntries.sort((a, b) => b.score - a.score);
    const seenCampLabels = new Set<string>();
    const campNodes: NodeRef[] = [];
    for (const { node } of activeScoredEntries) {
      if (campNodes.length >= topN) break;
      const normLabel = node.label.trim().toLowerCase();
      if (seenCampLabels.has(normLabel)) {
        const keptTwin = campNodes.find(n => n.label.trim().toLowerCase() === normLabel);
        warn(`buildGroundingEnvelope: skipping ${node.id} — label "${node.label}" duplicates already-selected ${keptTwin?.nodeId ?? '(unknown)'} in ${camp} camp`);
        continue;
      }
      seenCampLabels.add(normLabel);
      campNodes.push({ nodeId: node.id, label: node.label, camp });
    }
    nodesByCamp[camp] = campNodes;
  }

  // ADR-001: warn when a camp returns zero nodes (embedding corpus gap)
  for (const camp of [...inquiryCampSet(opts.camps)] as Camp[]) {
    const refs = nodesByCamp[camp];
    if (!refs || refs.length === 0) {
      warn(`buildGroundingEnvelope: zero nodes selected for camp '${camp}' — embedding corpus may be incomplete`);
      campCoverage[camp] ??= { bestRawScore: 0, lowCoverage: true };

    }
  }

  const envelope: GroundingEnvelope = { nodesByCamp };
  if (Object.keys(campCoverage).length > 0) envelope.campCoverage = campCoverage;
  if (anchorSituationId !== undefined) envelope.anchorSituationId = anchorSituationId;
  if (anchorSummary !== undefined) envelope.anchorSummary = anchorSummary;
  if (situationNodes !== undefined && situationNodes.length > 0) envelope.situationNodes = situationNodes;

  return { envelope, appliedTag };
}
