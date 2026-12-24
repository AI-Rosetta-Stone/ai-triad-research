// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Pure functions for formatting taxonomy data into BDI-structured context
 * for debate agent prompts. Extracted from useDebateStore for testability.
 */

import type { PovNode, SituationNode, GraphAttributes } from './taxonomyTypes.js';
import { interpretationText, isBdiInterpretation } from './taxonomyTypes.js';
import { POV_KEYS } from './types.js';
import { stripExcludes } from './helpers.js';
import { buildSituationRootLookup } from './taxonomyRelevance.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

export interface PolicyRef {
  id: string;
  action: string;
  source_povs?: string[];
}

/** Per-POV situation "register" statements (belief/desire/intention) from the
 *  comp-linguist sidecar. Keyed by POV long-form (accelerationist/safetyist/skeptic). */
export interface SituationPovStatement {
  belief_statement?: string;
  desire_statement?: string;
  intention_statement?: string;
}

/** One situation entry in the sidecar. `ok: false` (or absent statements) = skip. */
export interface SituationStatementEntry {
  ok: boolean;
  statements?: Partial<Record<string, SituationPovStatement>>;
}

/** Sidecar shape: situation-id → entry. Extra top-level keys (e.g. `_provenance`)
 *  are ignored — lookups are only ever by situation node ID. */
export type SituationStatements = Record<string, SituationStatementEntry>;

export interface TaxonomyContext {
  povNodes: PovNode[];
  situationNodes: SituationNode[];
  policyRegistry?: PolicyRef[];
  /** Positional vulnerability entries extracted from steelman_vulnerability attributes. */
  vulnerabilities?: { nodeId: string; label: string; text: string; score: number }[];
  /** Relevance scores by node ID. When present, enables primary/supporting tiering. */
  nodeScores?: Map<string, number>;
}

/** Map taxonomy categories to BDI sections */
export const CATEGORY_TO_BDI: Record<string, { header: string; framing: string }> = {
  'Beliefs': {
    header: '=== YOUR EMPIRICAL GROUNDING (what you take as true) ===',
    framing: 'These are the factual claims and empirical observations that ground your worldview.',
  },
  'Desires': {
    header: '=== YOUR NORMATIVE COMMITMENTS (what you argue should happen) ===',
    framing: 'These are the goals and principles you argue from. They are normative commitments, not empirical claims.',
  },
  'Intentions': {
    header: '=== YOUR REASONING APPROACH (how you construct arguments) ===',
    framing: 'These are the methods, frameworks, and argumentative strategies you use to connect beliefs to desires.',
  },
};

/** Format a single node's graph attributes as compact context lines */
export function formatNodeAttributes(attrs: GraphAttributes | undefined): string[] {
  if (!attrs) return [];
  const lines: string[] = [];
  if (attrs.assumes && attrs.assumes.length > 0) {
    lines.push(`  Assumes: ${attrs.assumes.join('; ')}`);
  }
  if (attrs.steelman_vulnerability) {
    const sv = attrs.steelman_vulnerability;
    lines.push(`  Key vulnerability: ${typeof sv === 'string' ? sv : Object.values(sv).filter(Boolean).join(' | ')}`);
  }
  if (attrs.possible_fallacies && attrs.possible_fallacies.length > 0) {
    const fallacyList = attrs.possible_fallacies
      .filter(f => f.confidence !== 'borderline')
      .map(f => `${f.fallacy.replace(/_/g, ' ')} (${f.confidence})`)
      .join(', ');
    if (fallacyList) lines.push(`  Watch for: ${fallacyList}`);
  }
  if (attrs.epistemic_type) {
    lines.push(`  Epistemic type: ${attrs.epistemic_type}`);
  }
  return lines;
}

/** Configurable limits for formatTaxonomyContext. All optional — defaults match prior hardcoded values. */
export interface FormatContextConfig {
  maxNodes?: number;
  primaryCount?: number;
  /** Max Desires per turn. Desires show 1-15% utilization — capping reduces token waste. Default: 5. */
  maxDesires?: number;
  vulnMax?: number;
  vulnEnabled?: boolean;
  fallacyConfidence?: 'likely' | 'all';
  fallacyEnabled?: boolean;
  policyMax?: number;
  policyEnabled?: boolean;
  sitPrimary?: number;
  /**
   * CHESS: IDs of branch root nodes to inject deeply. When set, only nodes
   * within these branches get full injection; other branches inject top-level
   * nodes only (safety margin). When absent, all nodes injected (existing behavior).
   */
  relevantBranches?: Set<string>;
  /**
   * Per-POV situation register statements (comp-linguist sidecar, t/1450).
   * When present, own-POV belief/desire/intention statements are injected under
   * each matching situation node. Loaded engine-side (Node-only); renderer callers
   * omit it (keeps this browser-safe module free of `fs`). Absent/null = feature off.
   */
  situationStatements?: SituationStatements | null;
  /**
   * Enable the RETRIEVED CONTEXT block for ai-retrieved/unverified nodes (t/3264).
   * Default: true. Set false for CLI/legacy paths that do not want the structural split.
   * No-op today (no nodes have verification_status set); safe to land inert.
   */
  retrievedContextEnabled?: boolean;
  /**
   * debate_grounding register text per node ID (t/3366, useDebateGrounding).
   * When present for a node, replaces description as grounding text.
   * Computed engine-side; absent = feature off.
   */
  debateGroundingOverrides?: Map<string, string>;
  /**
   * Per-node statement text (t/348 chat cap). When it returns a string for a node, that text replaces
   * the node's description in the prompt line. Absent or undefined = unchanged default. Takes precedence over
   * debateGroundingOverrides for that node. Never description or plain_description (TL p/140#24).
   */
  statementFor?: (nodeId: string) => string | undefined;
  /**
   * Tagged node IDs with their selection mode (t/3996, chat Prioritize path).
   * When mode is 'prioritize': tagged nodes sort first within each BDI category
   * (secondary to nodeScores when both are present) and receive a ▲ prefix —
   * distinct from ★ (relevance-primary) so the two signals read as independent dimensions.
   * Scope mode needs no change here — callers pre-filter ctx.povNodes to tagged-only.
   */
  tagSelection?: { taggedIds: Set<string>; mode: 'prioritize' };
}

/** Generate per-node inline guidance lines from metadata.
 *  Maps epistemic_type → ARGUE, falsifiability → ATTACK VIA, assumes → PREMISES,
 *  steelman_vulnerability → VULNERABLE, doctrinally_anchored → DO NOT CONCEDE. */
function argueLine(node: PovNode): string | undefined {
  const type = node.graph_attributes?.epistemic_type;
  if (type === 'empirical_claim') return '  ARGUE: cite specific data, peer-reviewed evidence, documented cases';
  if (type === 'normative_prescription') return '  ARGUE: coherence with stated principles, precedent, tradeoff acknowledgment';
  if (type === 'strategic_recommendation') return '  ARGUE: feasibility evidence, implementation precedent, cost-benefit';
  if (type === 'interpretive_lens') return '  ARGUE: analytical framework coherence, explanatory power, counter-interpretations';
  return undefined;
}

function attackLine(node: PovNode): string | undefined {
  const value = node.graph_attributes?.falsifiability;
  if (value === 'high') return '  ATTACK VIA: counter-evidence, methodological critique, replication failure';
  if (value === 'medium') return '  ATTACK VIA: scope limits, competing frameworks, edge cases';
  if (value === 'low') return '  ATTACK VIA: coherence challenge, analogical breakdown, generalization failure';
  return undefined;
}

function premisesLine(node: PovNode): string | undefined {
  const assumes = node.graph_attributes?.assumes;
  if (!assumes?.length) return undefined;
  return '  PREMISES: ' + assumes.slice(0, 2).map(a => `"${a}" — attackable`).join('; ');
}

function vulnerabilityLine(node: PovNode): string | undefined {
  const sv = node.graph_attributes?.steelman_vulnerability;
  if (!sv) return undefined;
  const text = typeof sv === 'string' ? sv : Object.values(sv).filter(Boolean).join(' | ');
  return text ? '  VULNERABLE: ' + text : undefined;
}

export function generateNodeGuidance(node: PovNode, category: string): string[] {
  const lines = [argueLine(node), attackLine(node), premisesLine(node), vulnerabilityLine(node)]
    .filter((line): line is string => line !== undefined);
  if (node.doctrinally_anchored) lines.push('  DO NOT CONCEDE — doctrinal boundary');
  return lines;
}

/** Compute weighted sort score: Beliefs use relevance×confidence, Desires use relevance×(priority/5), Intentions use relevance×(operationality/5). */
function weightedScore(node: PovNode, relevance: number, category: string): number {
  if (category === 'Beliefs' && node.confidence != null) {
    return relevance * node.confidence;
  }
  if (category === 'Desires' && node.priority != null) {
    return relevance * (node.priority / 5);
  }
  if (category === 'Intentions' && node.operationality != null) {
    return relevance * (node.operationality / 5);
  }
  return relevance;
}

/** Build inline weight label for a node: confidence for Beliefs, priority for Desires, operationality for Intentions. */
function nodeWeightLabel(node: PovNode, category: string): string {
  if (category === 'Beliefs' && node.confidence != null) {
    const conf = node.confidence;
    const anchor = node.doctrinally_anchored ? ', doctrinally anchored' : '';
    if (conf < 0.50) return ` [Speculative, confidence: ${conf.toFixed(2)}${anchor}]`;
    return ` (confidence: ${conf.toFixed(2)}${anchor})`;
  }
  if (category === 'Desires' && node.priority != null) {
    return ` (priority: ${node.priority}/5)`;
  }
  if (category === 'Intentions' && node.operationality != null) {
    return ` (operationality: ${node.operationality}/5)`;
  }
  return '';
}

/** Format taxonomy nodes into a BDI-structured context block for the LLM prompt */
/**
 * t/348: when statementFor is set, a node is rendered with its statement or not at all. An unresolved
 * node is omitted and WARNed, so description and debate_grounding never leak through the hook.
 */
function statementOrOmit(n: PovNode, cfg: FormatContextConfig): string | undefined {
  const text = cfg.statementFor?.(n.id);
  if (text === undefined) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', message: `statementFor returned no statement for ${n.id}; node omitted from the prompt (t/348)` });
  }
  return text;
}

/** RETRIEVED line text (t/348): with statementFor set, the same statement-or-omit rule; otherwise description, unchanged. */
function retrievedLineText(n: PovNode, cfg: FormatContextConfig): string | undefined {
  return cfg.statementFor ? statementOrOmit(n, cfg) : n.description;
}

/** POV line text (t/348, t/3366). Without statementFor: debate_grounding, else description (unchanged default). */
function nodePromptText(n: PovNode, cfg: FormatContextConfig): string | undefined {
  if (cfg.statementFor) return statementOrOmit(n, cfg);
  return cfg.debateGroundingOverrides?.get(n.id) ?? n.description;
}

function filterRelevantBranches(ctx: TaxonomyContext, cfg: FormatContextConfig): PovNode[] {
  if (!cfg.relevantBranches || cfg.relevantBranches.size === 0) return ctx.povNodes;
  const nodeMap = new Map(ctx.povNodes.map(n => [n.id, n]));
  const rootCache = new Map<string, string>();
  function findRoot(id: string): string {
    if (rootCache.has(id)) return rootCache.get(id)!;
    const node = nodeMap.get(id);
    if (!node || !node.parent_id) { rootCache.set(id, id); return id; }
    const root = findRoot(node.parent_id);
    rootCache.set(id, root);
    return root;
  }
  return ctx.povNodes.filter(n => {
    const root = findRoot(n.id);
    return cfg.relevantBranches!.has(root) || n.parent_id === null;
  });
}

function groupByCategory(nodes: PovNode[]): Record<string, PovNode[]> {
  const groups: Record<string, PovNode[]> = { Beliefs: [], Desires: [], Intentions: [] };
  for (const n of nodes) {
    const cat = n.category || 'Intentions';
    (groups[cat] ?? groups.Intentions).push(n);
  }
  return groups;
}

function sortCategoryNodes(nodes: PovNode[], cat: string, ctx: TaxonomyContext, cfg: FormatContextConfig): PovNode[] {
  const hasScores = Boolean(ctx.nodeScores && ctx.nodeScores.size > 0);
  const taggedIds = cfg.tagSelection?.taggedIds;
  if (!taggedIds && !hasScores) return nodes;
  return [...nodes].sort((a, b) => {
    if (taggedIds) {
      const aTag = taggedIds.has(a.id) ? 0 : 1;
      const bTag = taggedIds.has(b.id) ? 0 : 1;
      if (aTag !== bTag) return aTag - bTag;
    }
    if (hasScores) {
      const relA = ctx.nodeScores!.get(a.id) ?? 0;
      const relB = ctx.nodeScores!.get(b.id) ?? 0;
      return weightedScore(b, relB, cat) - weightedScore(a, relA, cat) || a.id.localeCompare(b.id);
    }
    return a.id.localeCompare(b.id);
  });
}

function renderPrimaryBdiNode(lines: string[], n: PovNode, cat: string, prefix: string, cfg: FormatContextConfig): void {
  const text = nodePromptText(n, cfg);
  if (text === undefined) return;
  lines.push(`${prefix}[${n.id}]${nodeWeightLabel(n, cat)}`);
  lines.push(`  "${n.label}" — ${stripExcludes(text)}`);
  const sv = n.graph_attributes?.steelman_vulnerability;
  if (sv) {
    const svText = typeof sv === 'string' ? sv : Object.values(sv).filter(Boolean).join(' | ');
    if (svText) lines.push(`  Vulnerability: ${svText}`);
  }
}

function bdiNodePrefix(n: PovNode, index: number, ctx: TaxonomyContext, cfg: FormatContextConfig): string {
  const hasScores = Boolean(ctx.nodeScores && ctx.nodeScores.size > 0);
  const taggedIds = cfg.tagSelection?.taggedIds;
  const primaryCount = cfg.primaryCount ?? 3;
  const isTagged = !!taggedIds && taggedIds.has(n.id);
  if (isTagged) return '▲ ';
  return hasScores && index < primaryCount ? '★ ' : '  ';
}

function renderBdiNode(lines: string[], n: PovNode, cat: string, index: number, ctx: TaxonomyContext, cfg: FormatContextConfig): void {
  const hasScores = Boolean(ctx.nodeScores && ctx.nodeScores.size > 0);
  const taggedIds = cfg.tagSelection?.taggedIds;
  const primaryCount = cfg.primaryCount ?? 3;
  const isTagged = !!taggedIds && taggedIds.has(n.id);
  const isPrimary = isTagged || !hasScores || index < primaryCount;
  const prefix = bdiNodePrefix(n, index, ctx, cfg);
  if (isPrimary) {
    renderPrimaryBdiNode(lines, n, cat, prefix, cfg);
  } else {
    lines.push(`${prefix}[${n.id}] "${n.label}"`);
  }
}

function pushCategoryInstruction(lines: string[], nodes: PovNode[], cat: string): void {
  if (cat === 'Beliefs' && nodes.some(n => n.confidence != null)) {
    lines.push('Ordered by evidential confidence. Lead with well-supported claims. When you cite a low-confidence Belief, acknowledge the uncertainty explicitly.');
  } else if (cat === 'Desires' && nodes.some(n => n.priority != null)) {
    lines.push('Ordered by priority. Lead with non-negotiable values. Lower-priority desires may be traded off in argument.');
  } else if (cat === 'Intentions' && nodes.some(n => n.operationality != null)) {
    lines.push('Ordered by operationality. Lead with concrete, actionable strategies. Lower-operationality intentions provide framing context but should not anchor your primary argument.');
  }
}

function renderCategory(lines: string[], nodes: PovNode[], cat: string, ctx: TaxonomyContext, cfg: FormatContextConfig): void {
  if (nodes.length === 0) return;
  const bdi = CATEGORY_TO_BDI[cat];
  lines.push(bdi.header);
  lines.push(bdi.framing);
  pushCategoryInstruction(lines, nodes, cat);
  let sorted = sortCategoryNodes(nodes, cat, ctx, cfg);
  if (cat === 'Desires') sorted = sorted.slice(0, cfg.maxDesires ?? 5);
  for (let i = 0; i < sorted.length; i++) renderBdiNode(lines, sorted[i], cat, i, ctx, cfg);
  lines.push('');
}

function renderFallacies(lines: string[], povSlice: PovNode[], cfg: FormatContextConfig): void {
  const fallacyLines: string[] = [];
  const fallacyEnabled = cfg.fallacyEnabled ?? true;
  const fallacyFilter = cfg.fallacyConfidence ?? 'likely';
  if (fallacyEnabled) for (const n of povSlice) {
    if (n.graph_attributes?.possible_fallacies && n.graph_attributes.possible_fallacies.length > 0) {
      const likely = n.graph_attributes.possible_fallacies.filter(f => fallacyFilter === 'all' || f.confidence === 'likely');
      for (const f of likely) fallacyLines.push(`- [${n.id}] ${n.label}: ${f.fallacy.replace(/_/g, ' ')} — ${f.explanation}`);
    }
  }
  if (fallacyLines.length === 0) return;
  lines.push('=== REASONING WATCHLIST (errors to self-monitor) ===');
  lines.push('These are reasoning patterns you tend toward. Self-monitor — if you catch yourself using one, flag it explicitly rather than letting it pass.');
  lines.push(...fallacyLines.slice(0, 10));
  lines.push('');
}

function renderRetrieved(lines: string[], retrievedNodes: PovNode[], cfg: FormatContextConfig): void {
  if (retrievedNodes.length === 0) return;
  lines.push('=== RETRIEVED CONTEXT (external reference — not your established beliefs) ===');
  lines.push('The following claims were retrieved from external sources or generated by AI enrichment.');
  lines.push('They are candidate evidence — evaluate them critically; do not treat as personal grounding.');
  lines.push('');
  for (const n of retrievedNodes) {
    const text = retrievedLineText(n, cfg);
    if (text === undefined) continue;
    const vs = n.graph_attributes?.verification_status ?? 'unverified';
    const weightLabel = nodeWeightLabel(n, n.category || 'Beliefs');
    lines.push(`  [${n.id}]${weightLabel} (${vs})`);
    lines.push(`  "${n.label}" — ${stripExcludes(text)}`);
  }
  lines.push('');
}

function renderSituationGroups(lines: string[], groups: { rootId: string; label: string; score: number; members: SituationNode[] }[], ctx: TaxonomyContext, pov: string, cfg: FormatContextConfig, injectedStatementIds: string[]): void {
  const otherPovs = POV_KEYS.filter(p => p !== pov);
  const sitStatements = cfg.situationStatements ?? null;
  const SIT_PRIMARY = cfg.sitPrimary ?? 5;
  let primaryCounter = 0;
  for (const group of groups) {
    if (group.members.length === 0) continue;
    lines.push('');
    lines.push(`## ${group.label}`);
    for (const n of group.members) {
      _renderSituationNode(lines, n, primaryCounter < SIT_PRIMARY, pov, otherPovs, sitStatements, injectedStatementIds);
      primaryCounter++;
    }
  }
}

function orderSituationGroups(groups: { rootId: string; label: string; score: number; members: SituationNode[] }[]): typeof groups {
  groups.sort((a, b) => b.score - a.score);
  const litm: typeof groups = [];
  let lo = 0, hi = groups.length;
  for (let i = 0; i < groups.length; i++) {
    if (i % 2 === 0) litm[lo++] = groups[i];
    else litm[--hi] = groups[i];
  }
  return litm;
}

function scoreSituationGroups(groups: Map<string, SituationNode[]>, nodeMap: Map<string, SituationNode>, hasScores: boolean, ctx: TaxonomyContext): { rootId: string; label: string; score: number; members: SituationNode[] }[] {
  const groupScores: { rootId: string; label: string; score: number; members: SituationNode[] }[] = [];
  for (const [rootId, members] of groups) {
    const rootNode = nodeMap.get(rootId);
    const label = rootNode?.label ?? rootId;
    const maxScore = hasScores ? Math.max(...members.map(n => ctx.nodeScores!.get(n.id) ?? 0)) : 0;
    groupScores.push({ rootId, label, score: maxScore, members });
  }
  return groupScores;
}

function buildSituationGroups(ctx: TaxonomyContext): { rootId: string; label: string; score: number; members: SituationNode[] }[] {
  const rootLookup = buildSituationRootLookup(ctx.situationNodes);
  const nodeMap = new Map(ctx.situationNodes.map(n => [n.id, n]));
  const groups = new Map<string, SituationNode[]>();
  for (const n of ctx.situationNodes) {
    const rootId = rootLookup.get(n.id) ?? n.id;
    const members = groups.get(rootId) ?? [];
    members.push(n);
    groups.set(rootId, members);
  }
  const hasScores = Boolean(ctx.nodeScores && ctx.nodeScores.size > 0);
  for (const [, members] of groups) {
    if (hasScores) members.sort((a, b) => (ctx.nodeScores!.get(b.id) ?? 0) - (ctx.nodeScores!.get(a.id) ?? 0) || a.id.localeCompare(b.id));
  }
  return scoreSituationGroups(groups, nodeMap, hasScores, ctx);
}

function renderHierarchicalSituations(lines: string[], ctx: TaxonomyContext, pov: string, cfg: FormatContextConfig, injectedStatementIds: string[]): void {
  renderSituationGroups(lines, orderSituationGroups(buildSituationGroups(ctx)), ctx, pov, cfg, injectedStatementIds);
}

function renderFlatSituations(lines: string[], ctx: TaxonomyContext, pov: string, cfg: FormatContextConfig, injectedStatementIds: string[]): void {
  const hasScores = Boolean(ctx.nodeScores && ctx.nodeScores.size > 0);
  let sortedSit: SituationNode[] = hasScores
    ? [...ctx.situationNodes].sort((a, b) => (ctx.nodeScores!.get(b.id) ?? 0) - (ctx.nodeScores!.get(a.id) ?? 0) || a.id.localeCompare(b.id))
    : [...ctx.situationNodes];
  const litm: SituationNode[] = new Array(sortedSit.length);
  let lo = 0, hi = sortedSit.length;
  for (let i = 0; i < sortedSit.length; i++) {
    if (i % 2 === 0) litm[lo++] = sortedSit[i];
    else litm[--hi] = sortedSit[i];
  }
  sortedSit = litm;
  const otherPovs = POV_KEYS.filter(p => p !== pov);
  const sitStatements = cfg.situationStatements ?? null;
  const SIT_PRIMARY = cfg.sitPrimary ?? 5;
  for (let i = 0; i < sortedSit.length; i++) _renderSituationNode(lines, sortedSit[i], i < SIT_PRIMARY, pov, otherPovs, sitStatements, injectedStatementIds);
}

function renderSituations(lines: string[], ctx: TaxonomyContext, pov: string, cfg: FormatContextConfig): void {
  if (ctx.situationNodes.length === 0) return;
  const injectedStatementIds: string[] = [];
  lines.push('=== SITUATIONS (contested concepts — cite sit- IDs in taxonomy_refs) ===');
  lines.push("These are contested concepts where perspectives diverge. When your argument engages a concept listed here, CITE its sit- ID in your taxonomy_refs — this tracks which contested concepts the debate actually addressed. Your interpretation differs from others'; understanding their full position helps you identify genuine disagreements.");
  const hasHierarchy = ctx.situationNodes.some(n => n.parent_id != null);
  if (hasHierarchy) renderHierarchicalSituations(lines, ctx, pov, cfg, injectedStatementIds);
  else renderFlatSituations(lines, ctx, pov, cfg, injectedStatementIds);
  const sitStatements = cfg.situationStatements ?? null;
  if (sitStatements && injectedStatementIds.length > 0) {
    getGlobalRecorder()?.record({
      type: 'turn.situation_inject', component: 'taxonomy-context', level: 'info',
      message: `Injected own-POV register statements for ${injectedStatementIds.length} situation(s)`,
      data: { situation_ids: injectedStatementIds, count: injectedStatementIds.length, pov },
    });
  }
}

function renderPolicy(lines: string[], pol: { id: string; action: string; source_povs?: string[] }, index: number, primaryCount: number): void {
  const povTag = pol.source_povs && pol.source_povs.length > 0 ? ` (${pol.source_povs.join(', ')})` : '';
  const prefix = index < primaryCount ? '★ ' : '  ';
  lines.push(`${prefix}[${pol.id}] ${pol.action}${povTag}`);
}

function policyRefs(ctx: TaxonomyContext): PolicyRef[] {
  return Array.isArray(ctx.policyRegistry) ? ctx.policyRegistry : [];
}

function renderPolicies(lines: string[], ctx: TaxonomyContext, cfg: FormatContextConfig): void {
  const registry = policyRefs(ctx);
  if (registry.length === 0 || !(cfg.policyEnabled ?? true)) return;
  const POLICY_LIMIT = cfg.policyMax ?? 10;
  const POLICY_PRIMARY = 3;
  const policies = registry.slice(0, POLICY_LIMIT);
  lines.push('');
  lines.push('=== POLICY ACTIONS (reference by pol-NNN ID when relevant) ===');
  lines.push('These are concrete policy actions identified in the research. When your argument supports or opposes a specific policy, reference its ID in your policy_refs.');
  if (policies.length > POLICY_PRIMARY) lines.push('(★ = most relevant to current topic)');
  for (let i = 0; i < policies.length; i++) renderPolicy(lines, policies[i], i, POLICY_PRIMARY);
}

function buildTaxonomyLegend(ctx: TaxonomyContext, cfg: FormatContextConfig): string[] {
  const hasScores = Boolean(ctx.nodeScores && ctx.nodeScores.size > 0);
  const taggedIds = cfg.tagSelection?.taggedIds;
  if (!taggedIds?.size && !hasScores) return [];
  const legend = [
    ...(taggedIds?.size ? ['▲ = tagged for this seat'] : []),
    ...(hasScores ? ['★ = most relevant to current topic'] : []),
  ].join(' · ');
  return [`(${legend})`, ''];
}

function splitGroundingAndRetrieved(filteredNodes: PovNode[], retrievedEnabled: boolean): { groundingNodes: PovNode[]; retrievedNodes: PovNode[] } {
  return {
    groundingNodes: retrievedEnabled
      ? filteredNodes.filter(n => !n.graph_attributes?.verification_status || n.graph_attributes.verification_status === 'curated')
      : filteredNodes,
    retrievedNodes: retrievedEnabled
      ? filteredNodes.filter(n => n.graph_attributes?.verification_status === 'ai-retrieved' || n.graph_attributes?.verification_status === 'unverified')
      : [],
  };
}

export function formatTaxonomyContext(ctx: TaxonomyContext, pov: string, maxNodes?: number, config?: FormatContextConfig): string {
  const cfg = config ?? {};
  const limit = cfg.maxNodes ?? maxNodes ?? 50;
  const filteredNodes = filterRelevantBranches(ctx, cfg);
  const { groundingNodes, retrievedNodes } = splitGroundingAndRetrieved(filteredNodes, cfg.retrievedContextEnabled !== false);
  const povSlice = groundingNodes.slice(0, limit);
  const groups = groupByCategory(povSlice);
  const lines: string[] = [];
  lines.push(...buildTaxonomyLegend(ctx, cfg));
  for (const cat of ['Beliefs', 'Desires', 'Intentions'] as const) renderCategory(lines, groups[cat], cat, ctx, cfg);
  renderFallacies(lines, povSlice, cfg);
  renderRetrieved(lines, retrievedNodes, cfg);
  renderSituations(lines, ctx, pov, cfg);
  renderPolicies(lines, ctx, cfg);
  return lines.join('\n');
}

function hasOwnStatements(entry: any, pov: string): boolean {
  const own = entry?.statements?.[pov];
  return !!own && !!(own.belief_statement || own.desire_statement || own.intention_statement);
}

function appendOwnStatements(lines: string[], own: any): void {
  lines.push(`  Register statements (your voice):`);
  if (own.belief_statement) lines.push(`    Belief: ${own.belief_statement}`);
  if (own.desire_statement) lines.push(`    Desire: ${own.desire_statement}`);
  if (own.intention_statement) lines.push(`    Intention: ${own.intention_statement}`);
}

function renderOwnStatements(lines: string[], n: SituationNode, pov: string, situationStatements: SituationStatements | null, injected: string[]): void {
  const entry = situationStatements?.[n.id];
  if (entry?.ok !== true) return;
  if (!hasOwnStatements(entry, pov)) return;
  appendOwnStatements(lines, entry.statements![pov]);
  injected.push(n.id);
}

function renderOwnInterpretation(lines: string[], n: SituationNode, pov: string, isPrimary: boolean): void {
  const interp = n.interpretations?.[pov as keyof typeof n.interpretations];
  if (!interp) return;
  const myInterp = typeof interp === 'object' ? interp : undefined;
  if (isPrimary && myInterp && isBdiInterpretation(interp)) {
    lines.push(`  Your interpretation (BDI breakdown):`);
    lines.push(`    Belief: ${myInterp.belief}`);
    lines.push(`    Desire: ${myInterp.desire}`);
    lines.push(`    Intention: ${myInterp.intention}`);
  } else {
    lines.push(`  Your interpretation: ${interpretationText(interp)}`);
  }
}

function renderOtherInterpretations(lines: string[], n: SituationNode, otherPovs: string[], isPrimary: boolean): void {
  if (isPrimary) {
    for (const p of otherPovs) {
      const val = n.interpretations?.[p as keyof typeof n.interpretations];
      if (!val) continue;
      if (isBdiInterpretation(val)) {
        lines.push(`  ${p.charAt(0).toUpperCase() + p.slice(1)}:`);
        lines.push(`    Belief: ${val.belief}`);
        lines.push(`    Desire: ${val.desire}`);
        lines.push(`    Intention: ${val.intention}`);
      } else {
        lines.push(`  ${p.charAt(0).toUpperCase() + p.slice(1)}: ${interpretationText(val)}`);
      }
    }
    return;
  }
  const otherInterps = otherPovs
    .map(p => ({ pov: p, text: interpretationText(n.interpretations?.[p as keyof typeof n.interpretations]) }))
    .filter(o => o.text.length > 0)
    .sort((a, b) => b.text.length - a.text.length || a.pov.localeCompare(b.pov));
  if (otherInterps.length === 0) return;
  const most = otherInterps[0];
  lines.push(`  ${most.pov.charAt(0).toUpperCase() + most.pov.slice(1)}: ${most.text}`);
  for (const other of otherInterps.slice(1)) {
    const truncated = other.text.length > 120 ? other.text.slice(0, 117) + '...' : other.text;
    lines.push(`  ${other.pov.charAt(0).toUpperCase() + other.pov.slice(1)}: ${truncated}`);
  }
}

function _renderSituationNode(
  lines: string[],
  n: SituationNode,
  isPrimary: boolean,
  pov: string,
  otherPovs: string[],
  situationStatements: SituationStatements | null,
  injected: string[],
): void {
  lines.push(`${isPrimary ? '★ ' : '  '}[${n.id}] ${n.label}: ${stripExcludes(n.description)}`);
  renderOwnStatements(lines, n, pov, situationStatements, injected);
  renderOwnInterpretation(lines, n, pov, isPrimary);
  renderOtherInterpretations(lines, n, otherPovs, isPrimary);
}

/** Instrumentation data for tracking what was injected vs what was used. */
export interface ContextInjectionManifest {
  [key: string]: unknown;
  povNodeIds: string[];
  povPrimaryIds: string[];
  situationNodeIds: string[];
  vulnerabilityCount: number;
  policyCount: number;
  totalTokenEstimate: number;
  /** Relevance scores for injected POV nodes (for calibration variance analysis). */
  nodeScores?: number[];
  /** Whether embedding or lexical fallback scoring was used. */
  scoring_mode?: 'embedding' | 'lexical';
}

/**
 * Compute the injection manifest — what node IDs would be injected for this context.
 * Call alongside formatTaxonomyContext and store on the transcript entry for usage analysis.
 */
function computePrimaryIds(ctx: TaxonomyContext, povSlice: PovNode[], primaryCount: number): string[] {
  const groups = groupByCategory(povSlice);
  const primaryIds: string[] = [];
  for (const cat of ['Beliefs', 'Desires', 'Intentions']) {
    const sorted = ctx.nodeScores
      ? groups[cat].sort((a, b) => {
          const relA = ctx.nodeScores!.get(a.id) ?? 0;
          const relB = ctx.nodeScores!.get(b.id) ?? 0;
          return weightedScore(b, relB, cat) - weightedScore(a, relA, cat) || a.id.localeCompare(b.id);
        })
      : groups[cat];
    for (let i = 0; i < Math.min(primaryCount, sorted.length); i++) primaryIds.push(sorted[i].id);
  }
  return primaryIds;
}

function computeTokenEstimate(povSlice: PovNode[], sitSlice: SituationNode[], sitPrimary: number, policyCount: number): number {
  return povSlice.length * 125
    + Math.min(sitSlice.length, sitPrimary) * 250
    + Math.max(0, sitSlice.length - sitPrimary) * 50
    + policyCount * 40;
}

function resolveManifestOptions(maxNodes: number | undefined, cfg: FormatContextConfig) {
  return {
    limit: cfg.maxNodes ?? maxNodes ?? 50,
    primaryCount: cfg.primaryCount ?? 3,
    sitPrimary: cfg.sitPrimary ?? 5,
  };
}

export function computeInjectionManifest(
  ctx: TaxonomyContext,
  pov: string,
  maxNodes?: number,
  config?: FormatContextConfig,
): ContextInjectionManifest {
  const cfg = config ?? {};
  const { limit, primaryCount: PRIMARY_COUNT, sitPrimary: SIT_PRIMARY } = resolveManifestOptions(maxNodes, cfg);
  const filteredNodes = filterRelevantBranches(ctx, cfg);
  const povSlice = filteredNodes.slice(0, limit);
  const primaryIds = computePrimaryIds(ctx, povSlice, PRIMARY_COUNT);
  const sitSlice = (ctx.situationNodes ?? []).slice(0, 8);
  const sitIds = sitSlice.map(n => n.id);
  const registry = policyRefs(ctx);
  const policyCount = Math.min(registry.length, cfg.policyMax ?? 10);
  const tokenEst = computeTokenEstimate(povSlice, sitSlice, SIT_PRIMARY, registry.length);
  const nodeScores = ctx.nodeScores ? povSlice.map(n => ctx.nodeScores!.get(n.id) ?? 0) : undefined;
  return {
    povNodeIds: povSlice.map(n => n.id),
    povPrimaryIds: primaryIds,
    situationNodeIds: sitIds,
    vulnerabilityCount: Math.min((ctx.vulnerabilities ?? []).length, cfg.vulnMax ?? 10),
    policyCount,
    totalTokenEstimate: tokenEst,
    nodeScores,
  };
}
