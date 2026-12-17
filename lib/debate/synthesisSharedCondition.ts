// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2430 (CL spec analyses/t2314/spec-synthesis-double-crux.md, option b): the deterministic check of `cruxes[].shared_condition`.
 * The model names, per crux, the camps that each STATED a condition that would change their view on the crux's question, with a verbatim quote
 * and the statement label (`S12`) of the entry it came from. Nothing here asks the model again. For each crux:
 *  - every camp's `quote` must be a substring of the entry its `entry_id` names (whitespace-normalised, otherwise verbatim);
 *  - that entry must exist and be a statement BY that camp; the camps must be distinct;
 *  - `shared` needs at least two camps, `one_sided` exactly one, `none` none.
 * A crux that fails ANY of these is downgraded to `{ status: 'none', camps: [] }` with ONE WARN naming the reasons: never kept, never silent.
 * `entry_id` becomes the entry's real id on a kept camp. Run after `linkStatementsWhenLabelled`. Mutates `data.cruxes`.
 * With the option off, a `shared_condition` the model sent anyway is removed (it was not asked for).
 */

import { STATEMENT_LABEL } from './synthesisLinks.js';

type Item = Record<string, unknown>;
type Warn = (operation: string, problem: string, recovery: string) => void;
const isItem = (v: unknown): v is Item => !!v && typeof v === 'object' && !Array.isArray(v);

/** A transcript entry as this check needs it. */
export interface SharedConditionEntry { id: string; speaker: string; content: string }

/** `absent` counts the cruxes that came back WITHOUT a `shared_condition` key (omitted, which is not the same as the model saying `none`); only when the option is on. */
export interface SharedConditionCounts { total: number; shared: number; oneSided: number; none: number; downgraded: number; absent: number; relocated: number }

const STATUSES = ['shared', 'one_sided', 'none'] as const;
const normalise = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** For the substring check only (the stored quote keeps its own characters): curly quotes and apostrophes read as straight on both sides (CL, p/183#309). */
const fold = (s: string): string => normalise(s).replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, '"');
/** A quote shorter than this many words (after normalising) is a fragment, not a stated condition (CL, p/183#309). */
export const MIN_QUOTE_WORDS = 5;

export interface CheckedCamp { pov: string; needs: 'true' | 'false'; quote: string; entry_id: string }

/** A quote that was not in the statement the model named but is in another statement by the SAME camp (t/2430 final pass, CL p/183#315). */
export interface Relocation { pov: string; from: string; to: string; many: number }

export type CampResult = { camp: CheckedCamp; relocation?: Relocation } | string;

/** Every statement BY this camp that holds the quote, in transcript order (index = position, so the label is `S<index + 1>`). */
function ownStatementsWith(quote: string, pov: string, entries: readonly SharedConditionEntry[]): number[] {
  const wanted = fold(quote);
  const found: number[] = [];
  entries.forEach((e, i) => { if (e.speaker.toLowerCase() === pov && fold(e.content).includes(wanted)) found.push(i); });
  return found;
}

/**
 * One camp entry: the checked camp, or why it fails. A quote that is in the statement the model named (by that camp) is kept as it is. A quote that is NOT there
 * but IS in another statement by the same camp is RELOCATED to the first such statement in transcript order (the model named a nearby statement, not the one it
 * copied from); a quote that no statement by that camp holds fails, whatever other camp or moderator or system entry holds it. An `entry_id` that is not a
 * statement label at all still fails: the model named no statement.
 */
/** The camp's own fields (pov, needs, quote) when they are usable, else why not. The statement it came from is placed by {@link placeQuote}. */
function parseCamp(raw: unknown): { pov: string; needs: 'true' | 'false'; quote: string; label: RegExpExecArray | null } | string {
  if (!isItem(raw)) return 'a camp entry is not an object';
  const pov = typeof raw.pov === 'string' ? raw.pov.trim().toLowerCase() : '';
  if (pov === '') return 'a camp entry names no pov';
  if (raw.needs !== 'true' && raw.needs !== 'false') return `${pov}: needs is not "true" or "false"`;
  const quote = typeof raw.quote === 'string' ? raw.quote : '';
  if (normalise(quote) === '') return `${pov}: no quote`;
  if (normalise(quote).split(' ').length < MIN_QUOTE_WORDS) return `${pov}: the quote is shorter than ${MIN_QUOTE_WORDS} words`;
  const label = typeof raw.entry_id === 'string' ? STATEMENT_LABEL.exec(raw.entry_id.trim()) : null;
  return { pov, needs: raw.needs, quote, label };
}

/** Where the quote really is: in the named statement (kept), else in the camp's first statement that holds it (relocated), else why it fails. */
export function placeQuote(p: { pov: string; needs: 'true' | 'false'; quote: string; label: RegExpExecArray }, entries: readonly SharedConditionEntry[]): CampResult {
  const { pov, quote, label } = p;
  const entry = entries[Number(label[1]) - 1];
  const camp = (id: string): CheckedCamp => ({ pov, needs: p.needs, quote: normalise(quote), entry_id: id });
  if (entry && entry.speaker.toLowerCase() === pov && fold(entry.content).includes(fold(quote))) return { camp: camp(entry.id) };
  const own = ownStatementsWith(quote, pov, entries);
  if (own.length > 0) return { camp: camp(entries[own[0]].id), relocation: { pov, from: `S${label[1]}`, to: `S${own[0] + 1}`, many: own.length } };
  if (!entry) return `${pov}: entry_id names no statement in this debate`;
  if (entry.speaker.toLowerCase() !== pov) return `${pov}: entry_id is a statement by ${entry.speaker}`;
  return `${pov}: the quote is not in the statement it names`;
}

function checkCamp(raw: unknown, entries: readonly SharedConditionEntry[]): CampResult {
  const p = parseCamp(raw);
  if (typeof p === 'string') return p;
  if (!p.label) return `${p.pov}: entry_id is not a statement id`;
  return placeQuote({ ...p, label: p.label }, entries);
}

/** The WARN text of one relocation: where the quote was and where it is, and when it is in several statements by the camp, that the first was taken. */
export function relocationNote(r: Relocation): string {
  const many = r.many > 1 ? `; the quote is in ${r.many} statements by ${r.pov}, the first in transcript order was taken` : '';
  return `${r.pov}: quote relocated from ${r.from} to ${r.to}${many}`;
}

/** The checked `shared_condition` of one crux, or the reasons it fails. */
function checkSharedCondition(raw: unknown, entries: readonly SharedConditionEntry[]): { status: 'shared' | 'one_sided' | 'none'; camps: CheckedCamp[]; relocations: Relocation[] } | string[] {
  if (!isItem(raw)) return ['shared_condition is not an object'];
  const status = STATUSES.find(s => s === raw.status);
  if (!status) return ['status is not shared, one_sided or none'];
  if (status === 'none') return { status, camps: [], relocations: [] };
  if (!Array.isArray(raw.camps)) return ['camps is not a list'];
  const reasons: string[] = [];
  const camps: CheckedCamp[] = [];
  const relocations: Relocation[] = [];
  for (const c of raw.camps) {
    const r = checkCamp(c, entries);
    if (typeof r === 'string') { reasons.push(r); continue; }
    camps.push(r.camp);
    if (r.relocation) relocations.push(r.relocation);
  }
  if (new Set(camps.map(c => c.pov)).size !== camps.length) reasons.push('the camps are not distinct');
  const need = status === 'shared' ? camps.length >= 2 : camps.length === 1;
  if (reasons.length === 0 && !need) reasons.push(status === 'shared' ? 'shared needs at least two camps' : 'one_sided needs exactly one camp');
  return reasons.length > 0 ? reasons : { status, camps, relocations };
}

function questionHead(crux: Item): string {
  return typeof crux.question === 'string' ? JSON.stringify(crux.question.slice(0, 60)) : '(no question)';
}

export function validateSharedConditions(
  cruxes: unknown,
  entries: readonly SharedConditionEntry[],
  enabled: boolean,
  warn?: Warn,
): SharedConditionCounts {
  const counts: SharedConditionCounts = { total: 0, shared: 0, oneSided: 0, none: 0, downgraded: 0, absent: 0, relocated: 0 };
  if (!Array.isArray(cruxes)) return counts;
  for (const c of cruxes) {
    if (!isItem(c)) continue;
    if (!('shared_condition' in c)) { if (enabled) counts.absent++; continue; }
    if (!enabled) { delete c.shared_condition; continue; }
    counts.total++;
    const checked = checkSharedCondition(c.shared_condition, entries);
    if (Array.isArray(checked)) {
      c.shared_condition = { status: 'none', camps: [] };
      counts.downgraded++;
      counts.none++;
      warn?.('Synthesis shared condition', `crux ${questionHead(c)}: ${checked.join('; ')}`, 'Downgraded this crux to none; the other cruxes are unaffected');
      continue;
    }
    c.shared_condition = { status: checked.status, camps: checked.camps };
    for (const r of checked.relocations) {
      counts.relocated++;
      warn?.('Synthesis shared condition', `crux ${questionHead(c)}: ${relocationNote(r)}`, 'Kept the camp with the id of the statement the quote is really in');
    }
    if (checked.status === 'shared') counts.shared++;
    else if (checked.status === 'one_sided') counts.oneSided++;
    else counts.none++;
  }
  return counts;
}
