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
export interface SharedConditionCounts { total: number; shared: number; oneSided: number; none: number; downgraded: number; absent: number }

const STATUSES = ['shared', 'one_sided', 'none'] as const;
const normalise = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** For the substring check only (the stored quote keeps its own characters): curly quotes and apostrophes read as straight on both sides (CL, p/183#309). */
const fold = (s: string): string => normalise(s).replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, '"');
/** A quote shorter than this many words (after normalising) is a fragment, not a stated condition (CL, p/183#309). */
export const MIN_QUOTE_WORDS = 5;

interface CheckedCamp { pov: string; needs: 'true' | 'false'; quote: string; entry_id: string }

/** One camp entry: the checked camp, or why it fails. */
function checkCamp(raw: unknown, entries: readonly SharedConditionEntry[]): CheckedCamp | string {
  if (!isItem(raw)) return 'a camp entry is not an object';
  const pov = typeof raw.pov === 'string' ? raw.pov.trim().toLowerCase() : '';
  if (pov === '') return 'a camp entry names no pov';
  if (raw.needs !== 'true' && raw.needs !== 'false') return `${pov}: needs is not "true" or "false"`;
  const quote = typeof raw.quote === 'string' ? raw.quote : '';
  if (normalise(quote) === '') return `${pov}: no quote`;
  if (normalise(quote).split(' ').length < MIN_QUOTE_WORDS) return `${pov}: the quote is shorter than ${MIN_QUOTE_WORDS} words`;
  const label = typeof raw.entry_id === 'string' ? STATEMENT_LABEL.exec(raw.entry_id.trim()) : null;
  if (!label) return `${pov}: entry_id is not a statement id`;
  const entry = entries[Number(label[1]) - 1];
  if (!entry) return `${pov}: entry_id names no statement in this debate`;
  if (entry.speaker.toLowerCase() !== pov) return `${pov}: entry_id is a statement by ${entry.speaker}`;
  if (!fold(entry.content).includes(fold(quote))) return `${pov}: the quote is not in the statement it names`;
  return { pov, needs: raw.needs, quote: normalise(quote), entry_id: entry.id };
}

/** The checked `shared_condition` of one crux, or the reasons it fails. */
function checkSharedCondition(raw: unknown, entries: readonly SharedConditionEntry[]): { status: 'shared' | 'one_sided' | 'none'; camps: CheckedCamp[] } | string[] {
  if (!isItem(raw)) return ['shared_condition is not an object'];
  const status = STATUSES.find(s => s === raw.status);
  if (!status) return ['status is not shared, one_sided or none'];
  if (status === 'none') return { status, camps: [] };
  if (!Array.isArray(raw.camps)) return ['camps is not a list'];
  const reasons: string[] = [];
  const camps: CheckedCamp[] = [];
  for (const c of raw.camps) {
    const r = checkCamp(c, entries);
    if (typeof r === 'string') reasons.push(r); else camps.push(r);
  }
  if (new Set(camps.map(c => c.pov)).size !== camps.length) reasons.push('the camps are not distinct');
  const need = status === 'shared' ? camps.length >= 2 : camps.length === 1;
  if (reasons.length === 0 && !need) reasons.push(status === 'shared' ? 'shared needs at least two camps' : 'one_sided needs exactly one camp');
  return reasons.length > 0 ? reasons : { status, camps };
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
  const counts: SharedConditionCounts = { total: 0, shared: 0, oneSided: 0, none: 0, downgraded: 0, absent: 0 };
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
    c.shared_condition = checked;
    if (checked.status === 'shared') counts.shared++;
    else if (checked.status === 'one_sided') counts.oneSided++;
    else counts.none++;
  }
  return counts;
}
