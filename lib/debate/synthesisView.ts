// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/809 (spec docs/ux/debate-synthesis-v2.md, t/807): the pure view-model for the synthesis
// "sponsor briefing" panel. Every join, label translation and rule lives here so the components
// stay presentational. Input is `entry.metadata.synthesis` (untyped JSON; every field optional,
// old debates have no ids) plus the debate's participants. List order is the engine's (t/769,
// t/775); nothing here re-ranks on camp.

import { POVER_INFO } from './types.js';
import { sanitizeSynthesisReaderText } from './synthesisReaderText.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import type { CampSlice } from './campSlice.js';

export type DisputeTypeKey = 'definitional' | 'empirical' | 'values';

export interface CampRef { id: string; label: string }

export interface DisputeVerdict {
  /** camp: a camp prevails; unresolved: the model said undecidable (or the value is unreadable);
   *  none: no preference was matched to this dispute. */
  kind: 'camp' | 'unresolved' | 'none';
  camp?: CampRef;
  /** The raw `prevails` value when it could not be read as a camp (shown as plain text). */
  raw?: string;
}

/** One camp's side of a dispute. `sourceEntryId` (the transcript entry where the camp states it) and
 *  `statementLabel` (`S12`, its 1-based transcript position, the label the transcript shows) are set only when
 *  the synthesis carries a validated `entry_id` and that entry is in the loaded debate (spec §13.9, t/847). */
export interface DisputePosition { camp: CampRef; stance: string; sourceEntryId?: string; statementLabel?: string }

/** `disputeN` (t/1155): the D# of the dispute the model linked this crux or question to; absent when the id is missing, '' or resolves to no dispute (old debates have none). */
export interface OpenQuestionView { id: string; text: string; disputeN?: string }

/** The BDI layer a disagreement names (`bdi_layer`), when it is one of the three known values. */
export type BdiLayer = 'belief' | 'desire' | 'intention';

export interface DisputeCardView {
  /** D1…Dn, in display order. */
  n: string;
  /** The disagreement's engine id (t/808), when present. */
  id?: string;
  point: string;
  /** Chip label; an unknown type keeps its raw value as `label` and `known: false`. */
  type: { label: string; raw: string; known: boolean; key?: DisputeTypeKey } | null;
  about: string | null;
  /** The raw BDI layer behind `about`; absent when the disagreement names none or an unknown one (t/1758). */
  layer?: BdiLayer;
  verdict: DisputeVerdict;
  /** The one-line "Why: …", or null. */
  why: string | null;
  rationale: string | null;
  whatWouldChange: string | null;
  resolvability: string | null;
  positions: DisputePosition[];
  /** True for a preference that matched no disagreement: its own card, no type chip. */
  unmatched: boolean;
  /** 'argument_map' when the dispute's preference was built from the argument map because Phase 1 listed no disagreements (t/1895): it has no positions of its own, and the row says so. Absent otherwise. */
  derivedFrom?: 'argument_map';
}

export interface StripSegment { n: string; outcome: 'camp' | 'unresolved'; camp?: CampRef; noVerdict: boolean }
export interface StripLegendItem { key: string; label: string; count: number }

export interface NextMoveView {
  kind: DisputeTypeKey;
  title: string;
  chip: string;
  body: string | null;
  /** The (first) dispute's full question of this type, always set when the move exists: the title is a fixed phrase
   *  with no dispute text, so the card shows the question here (t/835). */
  context: string | null;
}

export interface StrongestArgument {
  id: string;
  text: string;
  /** Incoming `supports` edges on this node. */
  supportedBy: number;
  /** Incoming `attacks` edges on this node. */
  challengedBy: number;
  /** Outgoing `supports`/`attacks` edges, where this node is the source: how many other arguments it engages. */
  engages: number;
  sourceEntryId: string;
}
/** One agreement point with the camps that share it and the flags Phase 1 wrote on it (t/2528). `povers` are the stored camp ids, distinct, `user` removed. */
export interface AgreementPointView { text: string; povers: string[]; converged: boolean; concededBy: string | null; originalDisagreement?: string }
export interface StrongestArgumentsCamp { camp: CampRef; items: StrongestArgument[] }

export interface SettleRow { key: DisputeTypeKey; type: string; action: string; ids: string[] }

/** A settle group by BDI layer (t/1758). `definitions` holds the disputes that are about terms, not about a layer. */
export type SettleLayer = 'beliefs' | 'desires' | 'intentions' | 'definitions';
export interface SettleByLayerRow { layer: SettleLayer; resolution: string; ids: string[] }

/** The words of one settle row, so the card and the export say the same thing (t/1768): `(D2, D3) are disputes about **beliefs** which can be resolved via new evidence`. */
export interface SettleSentenceParts {
  ids: string[];
  /** 'is a dispute' for one id, 'are disputes' for several. */
  verb: 'is a dispute' | 'are disputes';
  layer: SettleLayer;
  resolution: string;
}

export function settleSentenceParts(row: SettleByLayerRow): SettleSentenceParts {
  return { ids: [...row.ids], verb: row.ids.length === 1 ? 'is a dispute' : 'are disputes', layer: row.layer, resolution: row.resolution };
}

/** The whole sentence as text. `emphasise` wraps the layer word (Markdown bold in the export; the card renders its own element from the parts). */
export function settleSentence(row: SettleByLayerRow, emphasise: (word: string) => string = word => word): string {
  const p = settleSentenceParts(row);
  return `(${p.ids.join(', ')}) ${p.verb} about ${emphasise(p.layer)} which can be resolved via ${p.resolution}`;
}

export interface SynthesisView {
  title: string;
  debaters: CampRef[];
  bottomLine: {
    /** Up to the first 3 sentences. */
    paragraph: string | null;
    /** The remaining sentences (behind "Read more"), or null. */
    more: string | null;
    /** True when no `where_it_landed` exists and the paragraph is the counts-only template. */
    fromTemplate: boolean;
    decisiveCrux: string | null;
    settle: SettleRow[];
    /** The same disputes grouped by BDI layer, each group with its resolution phrase (t/1758). Empty groups are omitted. */
    settleByLayer: SettleByLayerRow[];
  };
  strip: {
    segments: StripSegment[];
    legend: StripLegendItem[];
    heading: string;
    ariaLabel: string;
    pending: boolean;
  } | null;
  nextMoves: NextMoveView[];
  /** `items` is the point texts (unchanged); `points` is the same list with each point's camps and flags (t/2528), in the same order. */
  agreements: { items: string[]; points: AgreementPointView[]; unreadable: boolean };
  disputes: DisputeCardView[];
  /** Strongest arguments (spec §13.3, t/827): one entry per debater camp in the fixed order accelerationist, safetyist,
   *  skeptic, each with its top engaged arguments (`items: []` when the camp has none). `[]` when there is no
   *  argument network or no camp has an engaged node: the section and its nav link are hidden. */
  strongestArguments: StrongestArgumentsCamp[];
  /** `ifYes` / `ifNo` are the model's prose on how positions move if the crux resolves each way (t/830); absent when not given. */
  cruxes: { n: string; type: DisputeTypeKey | null; typeLabel: string | null; rawType: string | null; question: string; ifYes?: string; ifNo?: string; disputeN?: string }[];
  openQuestions: OpenQuestionView[];
  /** Open questions in render order: one untitled group (flat), or themed groups (spec §8). */
  openQuestionGroups: { theme: string | null; questions: OpenQuestionView[] }[];
  /** Section nav: only sections with items (or the unreadable line). */
  nav: { key: 'common-ground' | 'disputes' | 'strongest-arguments' | 'cruxes' | 'open-questions'; label: string; count: number }[];
}

// ── Label tables (spec §5–§7) ──────────────────────────────────────────────

const TYPE_LABEL: Record<DisputeTypeKey, string> = {
  definitional: 'Definitional',
  empirical: 'Empirical',
  values: 'Values',
};

const SETTLE_ACTION: Record<DisputeTypeKey, string> = {
  definitional: 'Clearer terms',
  empirical: 'New evidence',
  values: 'A judgment call',
};

const BDI_LAYERS: readonly BdiLayer[] = ['belief', 'desire', 'intention'];

/** `{ layer }` for a known BDI layer, else nothing (the key stays absent). */
function layerField(layer: string | undefined): { layer?: BdiLayer } {
  return layer && (BDI_LAYERS as readonly string[]).includes(layer) ? { layer: layer as BdiLayer } : {};
}

const BDI_ABOUT: Record<string, string> = {
  belief: "about what's true",
  intention: 'about what the plan intends',
  desire: 'about what matters more',
};

/** `preferences[].criterion` → the clause after "the <Camp>'s argument". Codes come from
 *  lib/debate/prompts/synthesis.ts. An unknown code is shown raw, never blank. */
export const CRITERION_PHRASE: Record<string, string> = {
  empirical_evidence: 'cited more or better evidence',
  logical_validity: 'had fewer logical gaps',
  source_authority: 'drew on more authoritative sources',
  specificity: 'was more specific and testable',
  scope: 'took more relevant considerations into account',
  political_feasibility: 'was more likely to get through a legislature and be enforced',
  implementation_specificity: 'named concrete enforcement steps, timelines and responsible bodies',
};

export function typeKeyOf(raw: unknown): DisputeTypeKey | null {
  if (typeof raw !== 'string') return null;
  const k = raw.trim().toLowerCase();
  return k === 'definitional' || k === 'empirical' || k === 'values' ? k : null;
}

// ── Helpers ────────────────────────────────────────────────────────────────

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function campRef(id: string): CampRef {
  const info = (POVER_INFO as Record<string, { label?: string } | undefined>)[id];
  return { id, label: info?.label ?? id };
}

/** A camp id to its reference, with the label shown for it. */
type CampLabeler = (id: string) => CampRef;

/**
 * The camp labels for one view (t/2778, PA p/493#54 condition 2): with the topic's camps, a camp's label is the topic's
 * `label`; an id that is not one of them, and every id when no camps are passed, keeps campRef's label.
 */
function campRefIn(camps: CampSlice | undefined): CampLabeler {
  if (!camps) return campRef;
  return (id) => {
    const camp = camps.camps.find(c => c.key === id);
    return camp ? { id, label: camp.label } : campRef(id);
  };
}

/** Lower-case, strip punctuation and collapse whitespace, for the no-id join. */
export function normaliseText(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function tokenOverlap(a: string, b: string): number {
  const A = new Set(a.split(' ').filter(Boolean));
  const B = new Set(b.split(' ').filter(Boolean));
  if (A.size === 0 || B.size === 0) return 0;
  let both = 0;
  for (const t of A) if (B.has(t)) both++;
  return both / (A.size + B.size - both);
}

/**
 * The one text join for a preference's free-text `conflict` against the disagreements' `point`s, shared
 * by the engine (synthesisLinks.ts, when the model gave no valid disagreement_id) and this builder (old
 * debates with no ids). Returns the index of the matching point, or -1 when nothing matches clearly:
 * exactly one point equal after normalising; else exactly one point containing or contained by the
 * conflict (both at least 20 characters); else the single best word-overlap of at least 0.5 with no tie.
 * Never the first of several candidates: an unlinked preference stays unlinked (t/810, Design).
 */
export function matchPointIndex(conflict: string, points: readonly string[]): number {
  const c = normaliseText(conflict);
  if (c === '') return -1;
  const ps = points.map(normaliseText);
  const only = (hits: number[]): number => (hits.length === 1 ? hits[0] : -1);
  const idx = (pred: (p: string) => boolean): number[] => ps.flatMap((p, i) => (pred(p) ? [i] : []));
  const exact = idx(p => p === c);
  if (exact.length > 0) return only(exact);
  const contained = only(idx(p => p.length >= 20 && c.length >= 20 && (p.includes(c) || c.includes(p))));
  if (contained >= 0) return contained;
  let best = -1;
  let bestScore = 0;
  let tie = false;
  ps.forEach((p, i) => {
    const score = tokenOverlap(c, p);
    if (score > bestScore) { best = i; bestScore = score; tie = false; } else if (score === bestScore && score > 0) tie = true;
  });
  return bestScore >= 0.5 && !tie ? best : -1;
}

function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
}

/** `claim_id` → camp id, from the synthesis `argument_map` (claimant on every claim, including
 *  the nested attackers). */
function claimCamps(argumentMap: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (n: unknown): void => {
    if (!isRec(n)) return;
    const id = str(n.claim_id);
    const who = str(n.claimant);
    if (id && who && !out.has(id)) out.set(id, who);
    for (const k of ['supported_by', 'attacked_by']) arr(n[k]).forEach(visit);
  };
  arr(argumentMap).forEach(visit);
  return out;
}

function resolveVerdict(prevails: string | null, claims: Map<string, string>, debaters: CampRef[], ref: CampLabeler): DisputeVerdict {
  if (!prevails) return { kind: 'unresolved' };
  const v = prevails.trim();
  if (/^undecidable$/i.test(v)) return { kind: 'unresolved' };
  const claimCamp = claims.get(v);
  if (claimCamp) return { kind: 'camp', camp: ref(claimCamp) };
  const lower = v.toLowerCase();
  const named = debaters.find(d => lower === d.id || lower === d.label.toLowerCase());
  if (named) return { kind: 'camp', camp: named };
  return { kind: 'unresolved', raw: v };
}

function whyLine(verdict: DisputeVerdict, criterion: string | null): string | null {
  if (verdict.kind !== 'camp' || !verdict.camp || !criterion) return null;
  const phrase = CRITERION_PHRASE[criterion];
  return phrase ? `Why: the ${verdict.camp.label}'s argument ${phrase}.` : `Why: ${criterion}`;
}

// ── The builder ────────────────────────────────────────────────────────────

export interface BuildSynthesisInput {
  synthesis: unknown;
  /** Camp ids taking part (`active_povers`); non-camp speakers such as 'user' are ignored. */
  debaters: readonly string[];
  /** The session topic, used when the synthesis has no restated question. */
  topic?: string;
  /** True while the synthesis is still running: the strip shows "Verdicts pending". */
  pending?: boolean;
  /** The debate's `argument_network` (nodes with id, text, speaker, source_entry_id, computed_strength, turn_number;
   *  edges with source, target, type), for Strongest arguments (spec §13.3, t/827). Absent or null: no section. */
  argumentNetwork?: { nodes?: unknown; edges?: unknown } | null;
  /** The loaded debate's transcript entry ids in order (`transcript.map(e => e.id)`), for each dispute side's
   *  statement link (t/847). Absent: no side gets a link. */
  transcriptIds?: readonly string[];
  /** The debate topic's camps (t/2778): the debaters list keeps only these, and Strongest arguments lists them in the topic's
   *  declared order. Absent: the built-in AI camps, and a debater that is not one of them is left out with a WARN. */
  camps?: CampSlice;
}

interface Pref { conflict: string; prevails: string | null; criterion: string | null; rationale: string | null; change: string | null; disagreementId: string | null; derivedFrom: 'argument_map' | null }

function readPrefs(v: unknown): Pref[] {
  const out: Pref[] = [];
  for (const p of arr(v)) {
    if (!isRec(p)) continue;
    const conflict = str(p.conflict);
    if (!conflict) continue;
    out.push({
      conflict,
      prevails: str(p.prevails),
      criterion: str(p.criterion),
      rationale: str(p.rationale),
      change: str(p.what_would_change_this),
      disagreementId: str(p.disagreement_id),
      derivedFrom: p.derived_from === 'argument_map' ? 'argument_map' : null,
    });
  }
  return out;
}

/** Entry id → 1-based transcript position. */
type StatementIndex = ReadonlyMap<string, number>;

function positionOf(p: Rec, statements: StatementIndex, ref: CampLabeler): DisputePosition {
  const pos: DisputePosition = { camp: ref(str(p.pover) ?? 'unknown'), stance: str(p.stance) ?? '' };
  const entryId = str(p.entry_id);
  const at = entryId ? statements.get(entryId) : undefined;
  if (entryId && at !== undefined) { pos.sourceEntryId = entryId; pos.statementLabel = `S${at}`; }
  return pos;
}

/** `derivedFrom` only when the preference was built from the argument map (t/1895): the key is absent otherwise. */
function derivedField(p: Pref | null): { derivedFrom?: 'argument_map' } {
  return p?.derivedFrom ? { derivedFrom: p.derivedFrom } : {};
}

function disputeFromRaw(d: Rec, pref: Pref | null, claims: Map<string, string>, debaters: CampRef[], statements: StatementIndex, ref: CampLabeler): DisputeCardView {
  const rawType = str(d.type);
  const key = typeKeyOf(rawType);
  const layer = str(d.bdi_layer)?.toLowerCase();
  const verdict: DisputeVerdict = pref ? resolveVerdict(pref.prevails, claims, debaters, ref) : { kind: 'none' };
  return {
    n: '',
    id: str(d.id) ?? undefined,
    point: str(d.point) as string,
    type: rawType ? { label: key ? TYPE_LABEL[key] : rawType, raw: rawType, known: key !== null, key: key ?? undefined } : null,
    about: layer ? BDI_ABOUT[layer] ?? null : null,
    ...layerField(layer),
    verdict,
    why: pref ? whyLine(verdict, pref.criterion) : null,
    rationale: pref?.rationale ?? null,
    whatWouldChange: pref?.change ?? null,
    resolvability: str(d.resolvability),
    positions: arr(d.positions).filter(isRec)
      .map(p => positionOf(p, statements, ref))
      .filter(p => p.stance),
    unmatched: false,
    ...derivedField(pref),
  };
}

/** Disputes with the preference join (a valid disagreement_id first, then the engine's unique text
 *  match); a preference that matches no disagreement keeps its own card at the end, never dropped.
 *  Numbers them D1…Dn. */
function buildDisputes(s: Rec, claims: Map<string, string>, debaters: CampRef[], statements: StatementIndex, ref: CampLabeler): DisputeCardView[] {
  const prefs = readPrefs(s.preferences);
  const raw = arr(s.areas_of_disagreement).filter(isRec).filter(d => str(d.point));
  const points = raw.map(d => str(d.point) as string);
  const ids = raw.map(d => str(d.id));
  const target = prefs.map(p => {
    const byId = p.disagreementId ? ids.indexOf(p.disagreementId) : -1;
    return byId >= 0 ? byId : matchPointIndex(p.conflict, points);
  });
  const used = new Set<number>();
  const disputes = raw.map((d, di) => {
    const pi = target.findIndex((t, k) => t === di && !used.has(k));
    if (pi >= 0) used.add(pi);
    return disputeFromRaw(d, pi >= 0 ? prefs[pi] : null, claims, debaters, statements, ref);
  });
  prefs.forEach((p, i) => {
    if (used.has(i)) return;
    const verdict = resolveVerdict(p.prevails, claims, debaters, ref);
    disputes.push({
      n: '', point: p.conflict, type: null, about: null, verdict,
      why: whyLine(verdict, p.criterion), rationale: p.rationale, whatWouldChange: p.change,
      resolvability: null, positions: [], unmatched: true,
      ...derivedField(p),
    });
  });
  disputes.forEach((d, i) => { d.n = `D${i + 1}`; });
  return disputes;
}

function outcomeText(d: DisputeCardView, pending: boolean): string {
  if (pending) return 'verdict pending';
  if (d.verdict.kind === 'camp') return `${d.verdict.camp?.label} stronger`;
  return d.verdict.kind === 'none' ? 'no verdict' : 'unresolved';
}

function buildStrip(disputes: DisputeCardView[], debaters: CampRef[], pending: boolean, ref: CampLabeler): SynthesisView['strip'] {
  if (disputes.length === 0) return null;
  const segments: StripSegment[] = disputes.map(d => {
    const camp = !pending && d.verdict.kind === 'camp' ? d.verdict.camp : undefined;
    return { n: d.n, outcome: camp ? 'camp' : 'unresolved', camp, noVerdict: d.verdict.kind === 'none' };
  });
  const counts = new Map<string, number>(debaters.map(c => [c.id, 0]));
  for (const sg of segments) if (sg.camp) counts.set(sg.camp.id, (counts.get(sg.camp.id) ?? 0) + 1);
  const unresolved = disputes.filter(d => d.verdict.kind === 'unresolved').length;
  const noVerdict = disputes.filter(d => d.verdict.kind === 'none').length;
  const legend: StripLegendItem[] = [
    ...[...counts.entries()].map(([id, count]) => ({ key: id, label: ref(id).label, count })),
    { key: 'unresolved', label: 'Unresolved', count: pending ? disputes.length : unresolved },
  ];
  if (!pending && noVerdict > 0) legend.push({ key: 'none', label: 'No verdict', count: noVerdict });
  return {
    segments,
    legend,
    heading: pending ? 'Verdicts pending' : 'Which camp made the stronger case (model’s assessment)',
    ariaLabel: disputes.map(d => `${d.n}: ${outcomeText(d, pending)}.`).join(' '),
    pending,
  };
}

function templateParagraph(disputes: DisputeCardView[]): string | null {
  if (disputes.length === 0) return null;
  const decided = disputes.filter(d => d.verdict.kind === 'camp').length;
  const unresolved = disputes.filter(d => d.verdict.kind === 'unresolved').length;
  const none = disputes.filter(d => d.verdict.kind === 'none').length;
  const parts = [`The camps stated a stronger case on ${decided} of ${disputes.length} disputes`];
  if (unresolved) parts.push(`${unresolved} ${unresolved === 1 ? 'is' : 'are'} unresolved`);
  if (none) parts.push(`${none} ${none === 1 ? 'has' : 'have'} no verdict`);
  return `${parts.join('; ')}.`;
}

const TYPE_ORDER: DisputeTypeKey[] = ['definitional', 'empirical', 'values'];

const LAYER_GROUP: Record<BdiLayer, SettleLayer> = { belief: 'beliefs', desire: 'desires', intention: 'intentions' };
const TYPE_GROUP: Record<DisputeTypeKey, SettleLayer> = { empirical: 'beliefs', values: 'desires', definitional: 'definitions' };
const LAYER_ORDER: SettleLayer[] = ['beliefs', 'desires', 'intentions', 'definitions'];
const LAYER_RESOLUTION: Record<SettleLayer, string> = {
  beliefs: 'new evidence',
  desires: 'a judgment call or a trade-off',
  intentions: "a comparison of the plans' costs and risks",
  definitions: 'clearer terms',
};

/** The group a dispute settles under: its BDI layer, else its type; null when it has neither (it is left out). */
function settleGroupOf(d: DisputeCardView): SettleLayer | null {
  if (d.layer) return LAYER_GROUP[d.layer];
  return d.type?.key ? TYPE_GROUP[d.type.key] : null;
}

/** Disputes grouped by BDI layer in the fixed order beliefs, desires, intentions, definitions; ids in dispute order (t/1758). */
function buildSettleByLayer(disputes: DisputeCardView[]): SettleByLayerRow[] {
  return LAYER_ORDER
    .map(layer => ({ layer, resolution: LAYER_RESOLUTION[layer], ids: disputes.filter(d => settleGroupOf(d) === layer).map(d => d.n) }))
    .filter(row => row.ids.length > 0);
}

function buildBottomLine(tr: Rec, disputes: DisputeCardView[]): SynthesisView['bottomLine'] {
  const landed = str(tr.where_it_landed);
  const sentences = landed ? splitSentences(landed) : [];
  const ofType = (k: DisputeTypeKey): DisputeCardView[] => disputes.filter(d => d.type?.key === k);
  return {
    paragraph: landed ? sentences.slice(0, 3).join(' ') : templateParagraph(disputes),
    more: sentences.length > 3 ? sentences.slice(3).join(' ') : null,
    fromTemplate: !landed && disputes.length > 0,
    decisiveCrux: str(tr.what_would_resolve_it),
    settle: TYPE_ORDER.filter(k => ofType(k).length > 0)
      .map(k => ({ key: k, type: TYPE_LABEL[k], action: SETTLE_ACTION[k], ids: ofType(k).map(d => d.n) })),
    settleByLayer: buildSettleByLayer(disputes),
  };
}

/** Next-move title and chip per move type (spec §7, t/835): fixed phrases, no text from any dispute. */
const NEXT_MOVE_TITLE_AND_CHIP: Record<DisputeTypeKey, (ids: string) => [string, string]> = {
  definitional: ids => ['Define the key terms', `Settles ${ids}`],
  empirical: ids => ['Find a way to measure it', `Bears on ${ids}`],
  values: ids => ['Name the trade-off', `Answers ${ids}`],
};

/** Next moves: rule table only (spec §7), cheapest first. */
function buildNextMoves(disputes: DisputeCardView[]): NextMoveView[] {
  const moves: NextMoveView[] = [];
  for (const kind of TYPE_ORDER) {
    const ds = disputes.filter(d => d.type?.key === kind);
    if (ds.length === 0) continue;
    const ids = ds.map(d => d.n).join(', ');
    const body = ds.map(d => d.whatWouldChange ?? d.resolvability?.replace(/_/g, ' ') ?? null).find(Boolean) ?? null;
    const [title, chip] = NEXT_MOVE_TITLE_AND_CHIP[kind](ids);
    // The title is fixed per move type: text cut out of a dispute's free text can't be made reliably readable (t/835).
    // The card shows the (first) dispute's question as context, and the chip names every dispute of the type.
    moves.push({ kind, title, chip, body, context: ds[0].point });
  }
  return moves;
}

/** The D# of the dispute whose engine id is `id`; undefined for a missing or unknown id (t/1155). */
function disputeNOf(id: unknown, disputes: DisputeCardView[]): string | undefined {
  const key = str(id);
  return key ? disputes.find(d => d.id === key)?.n : undefined;
}

function buildCruxes(s: Rec, disputes: DisputeCardView[]): SynthesisView['cruxes'] {
  return arr(s.cruxes).filter(isRec).filter(c => str(c.question)).map((c, i) => {
    const raw = str(c.type);
    const key = typeKeyOf(raw);
    const ifYes = str(c.if_yes);
    const ifNo = str(c.if_no);
    return {
      n: `C${i + 1}`, type: key, typeLabel: raw ? (key ? TYPE_LABEL[key] : raw) : null, rawType: raw, question: str(c.question) as string,
      ...(ifYes ? { ifYes } : {}), ...(ifNo ? { ifNo } : {}),
      ...(disputeNOf(c.disagreement_id, disputes) ? { disputeN: disputeNOf(c.disagreement_id, disputes) } : {}),
    };
  });
}

function textOf(q: unknown): string | null {
  return isRec(q) ? str(q.question) ?? str(q.text) : str(q);
}

/**
 * Spec §8 (Design p/14#151): group by `unresolved_question_themes` (parallel to the questions, '' for
 * none) only when at least one theme covers 2+ questions, which guards against a model giving every
 * question its own label. Otherwise one flat list. Questions with no theme go in a final list with
 * no heading.
 */
function buildQuestionGroups(themes: unknown, questions: OpenQuestionView[]): SynthesisView['openQuestionGroups'] {
  if (questions.length === 0) return [];
  const themeOf = arr(themes);
  const labelled = questions.map((q, i) => ({ q, theme: str(themeOf[i]) }));
  const counts = new Map<string, number>();
  for (const { theme } of labelled) if (theme) counts.set(theme, (counts.get(theme) ?? 0) + 1);
  if (![...counts.values()].some(n => n >= 2)) return [{ theme: null, questions }];
  const groups: SynthesisView['openQuestionGroups'] = [...counts.keys()].map(theme => ({
    theme, questions: labelled.filter(l => l.theme === theme).map(l => l.q),
  }));
  const ungrouped = labelled.filter(l => !l.theme).map(l => l.q);
  if (ungrouped.length) groups.push({ theme: null, questions: ungrouped });
  return groups;
}

function buildNav(c: { agreements: number; agreementsUnreadable: boolean; disputes: number; strongest: number; cruxes: number; questions: number }): SynthesisView['nav'] {
  const nav: SynthesisView['nav'] = [];
  if (c.agreements || c.agreementsUnreadable) nav.push({ key: 'common-ground', label: 'Common ground', count: c.agreements });
  if (c.disputes) nav.push({ key: 'disputes', label: 'Disputes', count: c.disputes });
  if (c.strongest) nav.push({ key: 'strongest-arguments', label: 'Strongest arguments', count: c.strongest });
  if (c.cruxes) nav.push({ key: 'cruxes', label: 'Cruxes', count: c.cruxes });
  if (c.questions) nav.push({ key: 'open-questions', label: 'Open questions', count: c.questions });
  return nav;
}

// ── Strongest arguments (spec §13.3, t/827) ────────────────────────────────

const CAMP_ORDER = ['accelerationist', 'safetyist', 'skeptic'] as const;
const STRONGEST_PER_CAMP = 3;

interface AnNode { id: string; text: string; speaker: string; sourceEntryId: string; strength: number; turn: number; supports: number; attacks: number; outgoing: number; edges: number }

function readNodes(v: unknown): AnNode[] {
  const out: AnNode[] = [];
  for (const n of arr(v)) {
    if (!isRec(n)) continue;
    const id = str(n.id);
    const text = str(n.text);
    const speaker = str(n.speaker);
    if (!id || !text || !speaker) continue;
    out.push({
      id, text, speaker, sourceEntryId: str(n.source_entry_id) ?? '',
      strength: typeof n.computed_strength === 'number' && Number.isFinite(n.computed_strength) ? n.computed_strength : -Infinity,
      turn: typeof n.turn_number === 'number' && Number.isFinite(n.turn_number) ? n.turn_number : Infinity,
      supports: 0, attacks: 0, outgoing: 0, edges: 0,
    });
  }
  return out;
}

/**
 * The best-engaged arguments per camp. Same rule for every camp: a node counts only with at least one `supports` or
 * `attacks` edge, as source or target (a `revoice_of` edge is identity across register, not engagement); speakers
 * 'system' and 'document' are excluded; rank by `computed_strength` (a missing one below any number), then total
 * edges, then earlier `turn_number`, then input order; top 3. Camps in a fixed order, so no key depends on which
 * camp it is. `[]` when nothing is engaged for any camp.
 */
function buildStrongestArguments(network: BuildSynthesisInput['argumentNetwork'], debaters: CampRef[], campOrder: readonly string[], ref: CampLabeler): StrongestArgumentsCamp[] {
  if (!network || !isRec(network)) return [];
  const nodes = readNodes(network.nodes);
  const byId = new Map(nodes.map(n => [n.id, n]));
  for (const e of arr(network.edges)) {
    if (!isRec(e)) continue;
    const type = str(e.type);
    if (type !== 'supports' && type !== 'attacks') continue;
    const src = byId.get(str(e.source) ?? '');
    const tgt = byId.get(str(e.target) ?? '');
    if (src) { src.edges++; src.outgoing++; }
    if (tgt) { tgt.edges++; if (type === 'supports') tgt.supports++; else tgt.attacks++; }
  }
  const camps = campOrder.filter(c => debaters.some(d => d.id === c));
  const result = camps.map(camp => {
    const items = nodes
      .map((n, i) => ({ n, i }))
      .filter(({ n }) => n.speaker === camp && n.edges > 0)
      .sort((a, b) => b.n.strength - a.n.strength || b.n.edges - a.n.edges || a.n.turn - b.n.turn || a.i - b.i)
      .slice(0, STRONGEST_PER_CAMP)
      .map(({ n }) => ({ id: n.id, text: n.text, supportedBy: n.supports, challengedBy: n.attacks, engages: n.outgoing, sourceEntryId: n.sourceEntryId }));
    return { camp: ref(camp), items };
  });
  return result.some(c => c.items.length > 0) ? result : [];
}

const readerSafeCache = new WeakMap<object, Rec>();

/**
 * The synthesis as the reader should see it (t/1922, TL ruling t/1895): a stored synthesis written before the generation-time cleaner
 * (t/1895) can still hold claim ids and pipeline meta-text, and the data cleanups never reach another user's local data, so the same cleaner
 * runs here, on a COPY (the stored object is never changed or written back). The copy is memoised per stored object, so the cleaner runs once
 * per loaded synthesis and a second pass is a no-op; a WARN is recorded when it changed something.
 */
function readerSafe(synthesis: Rec): Rec {
  const hit = readerSafeCache.get(synthesis);
  if (hit) return hit;
  const copy = structuredClone(synthesis);
  let safe: Rec = synthesis;
  try {
    const changed = sanitizeSynthesisReaderText(copy);
    if (changed > 0) {
      safe = copy;
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', message: `Synthesis view: cleaned reader text of ${changed} stored field(s) at read time (claim ids or pipeline meta-text); the stored synthesis is unchanged`, data: { fields: changed } });
    }
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', message: 'Synthesis view: the read-time reader-text cleaner failed, the stored text is shown as it is', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
  readerSafeCache.set(synthesis, safe);
  return safe;
}

/**
 * The camps taking part, in the input order (t/2778): with the topic's camps, the debaters that are among them; without, the
 * built-in AI camps as before, and a WARN naming any debater left out because it is not one of them. 'user' is never a camp.
 */
function debatersOf(input: BuildSynthesisInput, ref: CampLabeler): CampRef[] {
  const others = input.debaters.filter(d => d !== 'user');
  const camps = input.camps;
  if (camps) {
    const notCamps = others.filter(d => !camps.campKeys.includes(d));
    if (notCamps.length > 0) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', message: `Synthesis view (buildSynthesisView): ${notCamps.length} debater(s) are not camps of topic "${camps.id}" and are left out; the debate may have been read under the wrong topic`, data: { dropped: notCamps, topic: camps.id } });
    }
    return others.filter(d => camps.campKeys.includes(d)).map(ref);
  }
  const dropped = others.filter(d => !(d in POVER_INFO));
  if (dropped.length > 0) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', message: `Synthesis view (buildSynthesisView): no topic camps were passed, so ${dropped.length} debater(s) that are not built-in AI camps are left out (WARN: fallback to the built-in AI camps)`, data: { dropped } });
  }
  return others.filter(d => d in POVER_INFO).map(campRef);
}

export function buildSynthesisView(input: BuildSynthesisInput): SynthesisView {
  const s: Rec = isRec(input.synthesis) ? readerSafe(input.synthesis) : {};
  const ref = campRefIn(input.camps);
  const debaters = debatersOf(input, ref);
  const tr: Rec = isRec(s.topic_resolution) ? s.topic_resolution : {};
  const statements = new Map<string, number>();
  (input.transcriptIds ?? []).forEach((id, i) => { if (typeof id === 'string' && !statements.has(id)) statements.set(id, i + 1); });
  const disputes = buildDisputes(s, claimCamps(s.argument_map), debaters, statements, ref);
  const agreementPoints = arr(s.areas_of_agreement).map(agreementPointOf).filter((x): x is AgreementPointView => !!x);
  const agreementItems = agreementPoints.map(p => p.text);
  const agreementsUnreadable = agreementItems.length === 0 && arr(s.unreadable_lists).includes('areas_of_agreement');
  const cruxes = buildCruxes(s, disputes);
  const strongestArguments = buildStrongestArguments(input.argumentNetwork, debaters, input.camps?.campKeys ?? CAMP_ORDER, ref);
  const questionDisputeIds = arr(s.unresolved_question_disagreement_ids);
  const openQuestions: OpenQuestionView[] = arr(s.unresolved_questions)
    .map((q, i) => ({ text: textOf(q), disputeN: disputeNOf(questionDisputeIds[i], disputes) }))
    .filter((x): x is { text: string; disputeN: string | undefined } => !!x.text)
    .map((x, i) => ({ id: `Q${i + 1}`, text: x.text, ...(x.disputeN ? { disputeN: x.disputeN } : {}) }));

  return {
    title: str(tr.restated_question) ?? input.topic ?? 'Debate synthesis',
    debaters,
    bottomLine: buildBottomLine(tr, disputes),
    strip: buildStrip(disputes, debaters, input.pending === true, ref),
    nextMoves: buildNextMoves(disputes),
    agreements: { items: agreementItems, points: agreementPoints, unreadable: agreementsUnreadable },
    disputes,
    strongestArguments,
    cruxes,
    openQuestions,
    openQuestionGroups: buildQuestionGroups(s.unresolved_question_themes, openQuestions),
    nav: buildNav({
      agreements: agreementItems.length, agreementsUnreadable, disputes: disputes.length,
      strongest: strongestArguments.filter(c => c.items.length > 0).length, cruxes: cruxes.length, questions: openQuestions.length,
    }),
  };
}

function textOf2(a: unknown): string | null {
  return isRec(a) ? str(a.point) : str(a);
}

/** An agreement point as the view shows it: its text, the distinct camps that share it (`user` removed), and the converged / conceded / original-disagreement flags (t/2528). A bare string is a point with no camps or flags. */
function agreementPointOf(a: unknown): AgreementPointView | null {
  const text = textOf2(a);
  if (!text) return null;
  const r: Rec = isRec(a) ? a : {};
  const povers = [...new Set(arr(r.povers).filter((p): p is string => typeof p === 'string' && p !== 'user'))];
  const original = str(r.original_disagreement);
  return { text, povers, converged: r.converged === true, concededBy: str(r.conceded_by), ...(original ? { originalDisagreement: original } : {}) };
}
