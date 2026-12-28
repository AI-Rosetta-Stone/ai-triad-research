import type {
  DebateTestedTier,
  DebateTestedVerdict,
  DebateTestedEntry,
  DebateTestedRevision,
  DebateTestedRecord,
  DebateTestedClaimOutcomes,
  DebateTestedConcession,
  StrongestAttackEncountered,
  PovNode,
} from './taxonomyTypes.js';
import type { ArgumentNetworkNode, ArgumentNetworkEdge } from './types.js';
import { classifyOutcome, countReferences } from './claimOutcomes.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { ActionableError } from './errors.js';

// ── Constants (all stipulated per metric-provenance-register) ──────────────

export const DEBATE_TESTED_DEFAULTS = {
  SEVERE_ATTACK_THRESHOLD: 0.5,
  /** A claim that ends below this under a severe attack is lost; one that started below it is neither (t/3550). */
  LOST_CLAIM_THRESHOLD: 0.3,
  /** A claim whose speaker conceded an attack on it: below this, lost (CONCEDE) or dented (CONCEDE-AND-PIVOT) (t/3550). */
  CONCEDED_CLAIM_THRESHOLD: 0.5,
  WELL_TESTED_MIN_CHALLENGES: 5,
  WELL_TESTED_MIN_DEBATES: 2,
  EVIDENCE_SATURATION: 5,
  COSMETIC_EDIT_SIMILARITY_THRESHOLD: 0.98,
} as const;

export const WELL_TESTED_EXCLUSION = {
  WELL_TESTED_INJECTION_MULTIPLIER: 0.5,
  REEXAMINATION_INTERVAL_DAYS: 90,
  REEXAMINATION_DEBATE_COUNT: 20,
  MAX_CONSECUTIVE_EXCLUDED_CYCLES: 3,
  MAX_TESTS_PER_NODE_PER_CYCLE: 1,
} as const;

// Testing-deficit weight per tier. Lives here (not severeTestScheduler.ts, which re-exports it)
// because taxonomyRelevance consumes it for the under-tested boost and must stay fs-free for the
// Electron renderer.
export const DEFICIT_SCORES: Record<string, number> = {
  untested: 1.0,
  cited: 0.7,
  stale: 0.6,
  contested: 0.4,
  well_tested: 0.1,
};

// Under-tested selection boost, applied with the well-tested exclusion when a debate runs in
// "exclude well-tested" mode (`exclude_greatest_hits`). A node of tier untested/cited within
// NEAR_MISS_WINDOW of the relevance threshold gets MAX_BOOST × DEFICIT_SCORES[tier] added to its
// score. Mirrors the lineage-boost shape (0.08 increment, 0.06 near-miss gate).
export const UNDER_TESTED_BOOST = {
  MAX_BOOST: 0.08,
  NEAR_MISS_WINDOW: 0.06,
  BOOSTED_TIERS: ['untested', 'cited'],
} as const;

export const VERDICT_WEIGHTS: Record<string, number> = {
  held: 1.0,
  refined_held: 1.0,
  refined_pending: 0.6,
  refined_rejected: 0.0,
  open: 0.25,
  weakened: -0.5,
  cited: 0.0,
};

export interface DebateTestedConstants {
  SEVERE_ATTACK_THRESHOLD: number;
  WELL_TESTED_MIN_CHALLENGES: number;
  WELL_TESTED_MIN_DEBATES: number;
  EVIDENCE_SATURATION: number;
}

// ── Pure tier/sort-key computation ─────────────────────────────────────────

export function computeTierAndSortKey(
  record: ReadonlyArray<DebateTestedEntry>,
  revisions: ReadonlyArray<DebateTestedRevision>,
  constants?: Partial<DebateTestedConstants>,
): { tier: DebateTestedTier; sort_key: number } {
  const c = { ...DEBATE_TESTED_DEFAULTS, ...constants };

  if (record.length === 0) return { tier: 'untested', sort_key: 0 };

  let challenges = 0;
  let held = 0;
  let weakened = 0;
  let evidence = 0;

  for (const entry of record) {
    const isChallenged = entry.strongest_attack_encountered != null &&
      entry.strongest_attack_encountered.strength >= c.SEVERE_ATTACK_THRESHOLD;

    if (isChallenged) {
      challenges++;
    }

    const weight = verdictWeight(entry.verdict, revisions);
    const attackStrength = entry.strongest_attack_encountered?.strength ?? 0;
    evidence += attackStrength * weight;

    if (entry.verdict === 'held') held++;
    if (entry.verdict === 'weakened') weakened++;
  }

  let tier: DebateTestedTier;

  if (challenges === 0) {
    tier = record.some(e => e.verdict !== 'cited') ? 'contested' : 'cited';
    if (record.every(e => e.verdict === 'cited')) tier = 'cited';
  } else if (qualifiesAsWellTested(record, revisions, c)) {
    tier = 'well_tested';
  } else {
    tier = 'contested';
  }

  const tierRank = tierToRank(tier);
  const clampedEvidence = Math.min(Math.max(evidence / c.EVIDENCE_SATURATION, 0), 0.99);
  const sort_key = Math.round((tierRank + clampedEvidence) * 100) / 100;

  return { tier, sort_key };
}

function tierToRank(tier: DebateTestedTier): number {
  switch (tier) {
    case 'untested': return 0;
    case 'cited': return 1;
    case 'contested': return 2;
    case 'well_tested': return 3;
  }
}

function verdictWeight(
  verdict: DebateTestedVerdict,
  revisions: ReadonlyArray<DebateTestedRevision>,
): number {
  if (verdict === 'refined') {
    const latest = revisions[revisions.length - 1];
    if (!latest) return VERDICT_WEIGHTS.refined_pending;
    if (latest.held_since === true) return VERDICT_WEIGHTS.refined_held;
    if (latest.held_since === false) return VERDICT_WEIGHTS.refined_rejected;
    return VERDICT_WEIGHTS.refined_pending;
  }
  return VERDICT_WEIGHTS[verdict] ?? 0;
}

/**
 * t/3568: only results the corrected rule made (`basis: 'own_claims'`, t/3550) count toward Well Tested; an older 'held'
 * says the item was used and attacked, not that it held. A 'weakened' still disqualifies, whichever rule made it.
 */
function qualifiesAsWellTested(
  record: ReadonlyArray<DebateTestedEntry>,
  revisions: ReadonlyArray<DebateTestedRevision>,
  c: DebateTestedConstants,
): boolean {
  const challenged = record.filter(e => e.basis === 'own_claims'
    && (e.strongest_attack_encountered?.strength ?? -1) >= c.SEVERE_ATTACK_THRESHOLD);
  return challenged.length >= c.WELL_TESTED_MIN_CHALLENGES
    && new Set(challenged.map(e => e.debate_id)).size >= c.WELL_TESTED_MIN_DEBATES
    && isWellTestedOutcome(record.filter(e => e.basis === 'own_claims' || e.verdict === 'weakened'), revisions);
}

function isWellTestedOutcome(
  record: ReadonlyArray<DebateTestedEntry>,
  revisions: ReadonlyArray<DebateTestedRevision>,
): boolean {
  const lastHeldIdx = findLastIndex(record, e => e.verdict === 'held');
  const lastWeakenedIdx = findLastIndex(record, e => e.verdict === 'weakened');

  if (lastWeakenedIdx > lastHeldIdx) return false;

  const hasRecentHeld = lastHeldIdx >= 0;
  const hasHeldRevision = revisions.some(r => r.held_since === true);

  return hasRecentHeld || hasHeldRevision;
}

function findLastIndex<T>(arr: ReadonlyArray<T>, pred: (v: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (pred(arr[i])) return i;
  }
  return -1;
}

// ── Description hash (injected — this module must stay crypto-free) ─────────
//
// This module is reachable from the Electron renderer (taxonomyRelevance imports
// WELL_TESTED_EXCLUSION/isReeligible), so it must not statically import Node's
// `crypto` — Vite's browser stub throws at load. Node callers inject the hasher
// via `setDescriptionHasher(computeDescriptionHash)` from debateTestedHash.js
// before harvesting. (t/1591)

let _descriptionHasher: ((description: string) => string) | null = null;

export function setDescriptionHasher(fn: (description: string) => string): void {
  _descriptionHasher = fn;
}

function descriptionHash(description: string): string {
  if (!_descriptionHasher) {
    throw new ActionableError({
      goal: 'Compute a Debate-Tested node description hash',
      problem: 'Description hasher not configured before harvesting.',
      location: 'debateTested.descriptionHash',
      nextSteps: [
        'Call setDescriptionHasher(computeDescriptionHash) — imported from debateTestedHash.js — before harvestDebateTested. Node-only path.',
      ],
    });
  }
  return _descriptionHasher(description);
}

// ── Falsifiability ordering (content-increase gate) ────────────────────────

const FALSIFIABILITY_RANK: Record<string, number> = { low: 1, medium: 2, high: 3 };

function falsifiabilityRank(level: string | undefined): number {
  return FALSIFIABILITY_RANK[level ?? ''] ?? 0;
}

// ── Harvest writer ─────────────────────────────────────────────────────────

export interface InjectionManifest {
  povNodeIds?: string[];
  povPrimaryIds?: string[];
}

export interface HarvestParams {
  debateId: string;
  date: string;
  pipelineVersion: string;
  anNodes: ReadonlyArray<ArgumentNetworkNode>;
  anEdges: ReadonlyArray<ArgumentNetworkEdge>;
  injectionManifest: InjectionManifest | null;
  taxonomyNodes: ReadonlyMap<string, PovNode>;
  refinedNodeIds?: ReadonlySet<string>;
  constants?: Partial<DebateTestedConstants>;
}

export interface HarvestResult {
  nodeId: string;
  entry: DebateTestedEntry;
  updatedRecord: DebateTestedRecord;
}

export function harvestDebateTested(params: HarvestParams): HarvestResult[] {
  const {
    debateId, date, pipelineVersion,
    anNodes, anEdges,
    injectionManifest, taxonomyNodes,
    refinedNodeIds = new Set(),
  } = params;
  const c = { ...DEBATE_TESTED_DEFAULTS, ...params.constants };

  const injectedNodeIds = new Set<string>(injectionManifest?.povNodeIds ?? []);

  const ownClaimsByNode = buildOwnClaimsByNode(anNodes);
  const unrecorded = debaterClaims(anNodes).filter(n => n.about_refs === undefined);
  const unrecordedNodeIds = new Set(unrecorded.flatMap(refIds));
  warnUnrecorded(debateId, unrecorded.length);

  const engagedNodeIds = new Set<string>();
  for (const nodeId of [...anNodes.flatMap(refIds), ...ownClaimsByNode.keys()]) {
    if (injectedNodeIds.has(nodeId)) engagedNodeIds.add(nodeId);
  }

  const results: HarvestResult[] = [];

  for (const nodeId of engagedNodeIds) {
    const povNode = taxonomyNodes.get(nodeId);
    if (!povNode) continue;
    // All three BDI categories are debate-tested; situation nodes (sit-*/cc-*)
    // have no BDI category and coerce to undefined here, staying excluded (t/1660).
    if (!categoryToBdiImpact(povNode.category)) continue;

    const claims = ownClaimsByNode.get(nodeId) ?? [];
    const basis = claims.length === 0 && unrecordedNodeIds.has(nodeId) ? 'not_recorded' : 'own_claims';
    const strongest = findStrongestAttack(claims, anNodes, anEdges);
    const isChallenged = strongest != null && strongest.strength >= c.SEVERE_ATTACK_THRESHOLD;
    const judged = judgeClaims(claims, anNodes, anEdges, c.SEVERE_ATTACK_THRESHOLD);
    const isRefined = refinedNodeIds.has(nodeId);

    const verdict = determineVerdict(isChallenged, isRefined, judged);

    const entry: DebateTestedEntry = {
      debate_id: debateId,
      date,
      pipeline_version: pipelineVersion,
      verdict,
      strongest_attack_encountered: strongest,
      claim_outcomes: judged.outcomes,
      concession: judged.concededAtTurn === null
        ? null
        : { type: 'full', turn: String(judged.concededAtTurn) },
      basis,
    };

    const existing = povNode.graph_attributes?.debate_tested;
    const updatedRecord = mergeEntry(entry, existing, povNode, isRefined, c);
    results.push({ nodeId, entry, updatedRecord });
  }

  return results;
}

/**
 * The basis of a 'cited' entry for an item no claim of this debate was judged for (t/3550): a
 * debate that recorded no claim's items is 'not_recorded', so a later pass can find and redo it.
 */
export function citedBasis(anNodes: ReadonlyArray<ArgumentNetworkNode>): 'own_claims' | 'not_recorded' {
  return anNodes.some(n => n.about_refs !== undefined) ? 'own_claims' : 'not_recorded';
}

// ── Internal helpers ───────────────────────────────────────────────────────

/**
 * Map a POV node's BDI `category` to its `bdi_impact` key. Returns `undefined`
 * for anything that is not one of the three BDI categories — notably situation
 * nodes (`sit-*`/`cc-*`), which have no BDI category and must stay excluded from
 * debate-tested harvesting. Mirrors the PS map in `Get-NodeTestingRecord.ps1`
 * (`@{ belief = 'Beliefs'; desire = 'Desires'; intention = 'Intentions' }`).
 * Takes `string` (not `Category`) so runtime situation nodes coerce to
 * `undefined` rather than a spurious match (t/1660).
 */
export function categoryToBdiImpact(
  category: string,
): 'belief' | 'desire' | 'intention' | undefined {
  switch (category) {
    case 'Beliefs': return 'belief';
    case 'Desires': return 'desire';
    case 'Intentions': return 'intention';
    default: return undefined;
  }
}

function debaterClaims(anNodes: ReadonlyArray<ArgumentNetworkNode>): ArgumentNetworkNode[] {
  return anNodes.filter(n => n.speaker !== 'system' && n.speaker !== 'document');
}

/** The items a claim's whole turn cited (older sessions store `{ node_id }` objects). */
function refIds(claim: ArgumentNetworkNode): string[] {
  if (claim.speaker === 'system' || claim.speaker === 'document') return [];
  return (claim.taxonomy_refs ?? []).map(ref => typeof ref === 'string' ? ref : (ref as { node_id: string }).node_id);
}

/** Claims by the item each is itself about (t/3550): never the turn's citation list. */
function buildOwnClaimsByNode(
  anNodes: ReadonlyArray<ArgumentNetworkNode>,
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const claim of debaterClaims(anNodes)) {
    for (const nodeId of claim.about_refs ?? []) {
      let list = map.get(nodeId);
      if (!list) { list = []; map.set(nodeId, list); }
      list.push(claim.id);
    }
  }
  return map;
}

/** One warning per debate, not one per claim: small local models often leave the field out. */
function warnUnrecorded(debateId: string, count: number): void {
  if (count === 0) return;
  const message = `[debate-tested] debate ${debateId}: ${count} claim(s) do not say which item they are about; they count for no item`;
  console.warn(message);
  getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-tested', level: 'warn', debate_id: debateId, message });
}

function findStrongestAttack(
  claimIds: string[],
  anNodes: ReadonlyArray<ArgumentNetworkNode>,
  anEdges: ReadonlyArray<ArgumentNetworkEdge>,
): StrongestAttackEncountered | null {
  const claimSet = new Set(claimIds);
  let strongest: StrongestAttackEncountered | null = null;

  for (const edge of anEdges) {
    if (edge.type !== 'attacks') continue;
    if (!claimSet.has(edge.target)) continue;

    const attacker = anNodes.find(n => n.id === edge.source);
    if (!attacker) continue;

    const strength = attacker.computed_strength ?? 0;
    if (!strongest || strength > strongest.strength) {
      strongest = {
        claim_id: attacker.id,
        strength,
        scheme: edge.attack_type ?? 'unknown',
        challenger_camp: typeof attacker.speaker === 'string' ? attacker.speaker : 'unknown',
      };
    }
  }

  return strongest;
}

interface JudgedClaims {
  outcomes: DebateTestedClaimOutcomes;
  /** Claims that could have been lost: those that did not start below the lost line. */
  standing: number;
  /** Of those, the ones that were attacked. */
  standingAttacked: number;
  standingSeverelyAttacked: number;
  /** Attacked claims that are neither lost nor held. */
  dented: number;
  concededAtTurn: number | null;
}

/**
 * 'full' for CONCEDE, 'part' for CONCEDE-AND-PIVOT, which gives up part and attacks the rest (and
 * which debaters are asked to make, so it cannot mean defeat alone). The other support moves
 * (EXTEND, INTEGRATE) give nothing up.
 */
function concedeKind(scheme: string | undefined): 'full' | 'part' | null {
  const words = scheme?.toUpperCase().replace(/[-_\s]+/g, ' ').trim();
  if (words === 'CONCEDE') return 'full';
  return words === 'CONCEDE AND PIVOT' ? 'part' : null;
}

/** What the claim's own speaker conceded about an attack on it; a plain concession outweighs a partial one. */
function concessionOn(
  claim: ArgumentNetworkNode,
  byId: ReadonlyMap<string, ArgumentNetworkNode>,
  anEdges: ReadonlyArray<ArgumentNetworkEdge>,
): { kind: 'full' | 'part'; turn: number } | null {
  const attackerIds = new Set(anEdges
    .filter(e => e.type === 'attacks' && e.target === claim.id && byId.get(e.source)?.speaker !== claim.speaker)
    .map(e => e.source));
  let found: { kind: 'full' | 'part'; turn: number } | null = null;
  for (const e of anEdges) {
    const by = byId.get(e.source);
    const kind = concedeKind(e.scheme);
    if (e.type !== 'supports' || !kind || !attackerIds.has(e.target) || by?.speaker !== claim.speaker) continue;
    if (kind === 'full') return { kind, turn: by.turn_number };
    found ??= { kind, turn: by.turn_number };
  }
  return found;
}

/**
 * Judge an item's own claims (t/3550). Lost: started at the lost line or above, and ended below it
 * under a severe attack, or its speaker conceded an attack on it and it ended below the concession
 * line. Dented (neither lost nor held): the same, but the concession was part of a pivot. A claim
 * that started below the lost line was weak before anyone attacked it, so it is neither lost nor
 * held. All thresholds are stipulated.
 */
function judgeClaims(
  claimIds: string[],
  anNodes: ReadonlyArray<ArgumentNetworkNode>,
  anEdges: ReadonlyArray<ArgumentNetworkEdge>,
  severeAttack: number,
): JudgedClaims {
  const byId = new Map(anNodes.map(n => [n.id, n]));
  const judged: JudgedClaims = {
    outcomes: { thrived: 0, survived: 0, died: 0 }, standing: 0, standingAttacked: 0, standingSeverelyAttacked: 0, dented: 0, concededAtTurn: null,
  };

  for (const id of new Set(claimIds)) {
    const claim = byId.get(id);
    if (!claim) continue;
    const start = claim.base_strength ?? 0.5;
    if (start < DEBATE_TESTED_DEFAULTS.LOST_CLAIM_THRESHOLD) continue;
    judged.standing++;

    const end = claim.computed_strength ?? start;
    const attackers = anEdges.filter(e => e.type === 'attacks' && e.target === id).map(e => byId.get(e.source));
    if (attackers.length > 0) judged.standingAttacked++;
    const severe = attackers.some(a => (a?.computed_strength ?? 0) >= severeAttack);
    if (severe) judged.standingSeverelyAttacked++;
    const conceded = concessionOn(claim, byId, anEdges);
    const low = end < DEBATE_TESTED_DEFAULTS.CONCEDED_CLAIM_THRESHOLD;
    const lostToConcession = low && conceded?.kind === 'full';
    if (lostToConcession) judged.concededAtTurn ??= conceded!.turn;

    if (lostToConcession || (severe && end < DEBATE_TESTED_DEFAULTS.LOST_CLAIM_THRESHOLD)) {
      judged.outcomes.died++;
    } else if (low && conceded?.kind === 'part') {
      judged.dented++;
    } else {
      // `classifyOutcome` still says which of the rest thrived; its own 'died' cannot apply here.
      const outcome = classifyOutcome(claim, countReferences(id, anEdges));
      judged.outcomes[outcome === 'thrived' ? 'thrived' : 'survived']++;
    }
  }

  if (judged.dented > 0) judged.outcomes.dented = judged.dented;
  return judged;
}

function determineVerdict(
  isChallenged: boolean,
  isRefined: boolean,
  judged: JudgedClaims,
): DebateTestedVerdict {
  if (!isChallenged && !isRefined) return 'cited';

  if (isRefined) return 'refined';

  // Every attacked claim was weak from the start: the item was challenged, but nothing shows either way.
  if (judged.standingAttacked === 0) return 'open';

  const { died } = judged.outcomes;
  if (died >= Math.ceil(judged.standingAttacked / 2)) return 'weakened';
  // 'held' needs a severe attack on a claim that could be lost: one on a weak-start claim tests nothing.
  return died === 0 && judged.dented === 0 && judged.standingSeverelyAttacked > 0 ? 'held' : 'open';
}

function mergeEntry(
  entry: DebateTestedEntry,
  existing: DebateTestedRecord | undefined,
  povNode: PovNode,
  isRefined: boolean,
  constants: DebateTestedConstants,
): DebateTestedRecord {
  const record = [...(existing?.record ?? []), entry];
  const revisions = [...(existing?.revisions ?? [])];

  if (isRefined) {
    revisions.push({
      date: entry.date,
      debate_id: entry.debate_id,
      held_since: null,
      prior_falsifiability: povNode.graph_attributes?.falsifiability,
    });
  }

  if (entry.verdict === 'held' && revisions.length > 0) {
    const currentHash = descriptionHash(povNode.description);
    const storedHash = existing?.description_hash;
    for (const rev of revisions) {
      if (rev.held_since !== null) continue;
      if (storedHash && storedHash !== currentHash) continue;
      const currentFalsifiability = povNode.graph_attributes?.falsifiability;
      if (rev.prior_falsifiability &&
          falsifiabilityRank(currentFalsifiability) < falsifiabilityRank(rev.prior_falsifiability)) {
        continue;
      }
      rev.held_since = true;
    }
  }

  if (entry.verdict === 'weakened' && revisions.length > 0) {
    for (const rev of revisions) {
      if (rev.held_since === null) rev.held_since = false;
    }
  }

  let engagements = (existing?.engagements ?? 0) + 1;
  let challenges = existing?.challenges ?? 0;
  let held = existing?.held ?? 0;
  let weakened = existing?.weakened ?? 0;

  const isChallenged = entry.strongest_attack_encountered != null &&
    entry.strongest_attack_encountered.strength >= constants.SEVERE_ATTACK_THRESHOLD;
  if (isChallenged) challenges++;
  if (entry.verdict === 'held') held++;
  if (entry.verdict === 'weakened') weakened++;

  const { tier, sort_key } = computeTierAndSortKey(record, revisions, constants);

  const newDescriptionHash = isRefined
    ? descriptionHash(povNode.description)
    : (existing?.description_hash ?? descriptionHash(povNode.description));

  return {
    tier,
    sort_key,
    engagements,
    challenges,
    held,
    weakened,
    revisions,
    last_tested: newestDate(record, existing),
    description_hash: newDescriptionHash,
    record,
  };
}

/**
 * t/3641: a record's `last_tested` is its newest entry's date, never the last one added — a data run adds debates in file-name
 * order. `prior` is the stored record, whose date this never goes back from.
 */
export function newestDate(record: readonly DebateTestedEntry[], prior?: Pick<DebateTestedRecord, 'last_tested'>): string {
  return record.reduce((newest, e) => (e.date > newest ? e.date : newest), prior?.last_tested ?? '');
}

// ── NodeTestingRecord — cross-language contract with PS Get-NodeTestingRecord ─

export interface NodeTestingRecord {
  nodeId: string;
  pov: string;
  category: string;
  label: string;
  tier: DebateTestedTier;
  sortKey: number;
  engagements: number;
  challenges: number;
  held: number;
  weakened: number;
  lastTested: string;
  refined: boolean;
  stale: boolean;
  challengerCamps: string[];
  importance?: number;
  deficit?: number;
  testingPriority?: number;
}

// ── Re-eligibility check (Phase 3 exclusion lever) ───────────────────────────

export function getLastTestedDate(dt: DebateTestedRecord): Date {
  return new Date(newestDate(dt.record, dt));
}

export function getChallengerCamps(dt: DebateTestedRecord): Set<string> {
  const camps = new Set<string>();
  for (const entry of dt.record) {
    if (entry.strongest_attack_encountered?.challenger_camp) {
      camps.add(entry.strongest_attack_encountered.challenger_camp);
    }
  }
  return camps;
}

export function isReeligible(
  dt: DebateTestedRecord,
  organicCitationsSinceLastTest: number,
  consecutiveExclusions: number,
  now: Date,
): boolean {
  const lastTested = getLastTestedDate(dt);
  const daysSince = (now.getTime() - lastTested.getTime()) / (1000 * 60 * 60 * 24);
  if (daysSince > WELL_TESTED_EXCLUSION.REEXAMINATION_INTERVAL_DAYS) return true;

  if (organicCitationsSinceLastTest >= WELL_TESTED_EXCLUSION.REEXAMINATION_DEBATE_COUNT) return true;

  if (consecutiveExclusions >= WELL_TESTED_EXCLUSION.MAX_CONSECUTIVE_EXCLUDED_CYCLES) return true;

  const camps = getChallengerCamps(dt);
  if (camps.size <= 1 && dt.record.length > 0) return true;

  return false;
}
