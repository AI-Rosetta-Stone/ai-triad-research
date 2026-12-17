// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Synthesis v2 data (t/808, spec docs/ux/debate-synthesis-v2.md §2, §8, §9). The panel shows each
 * disagreement once with its verdict on the same card, so it needs a join the model's free text can't give:
 *
 * - `areas_of_disagreement[].id`: assigned here, in code, in model order (`d1`, `d2`, ...). The model is not
 *   asked for ids: a code-assigned id is unique by construction and stays on the item through ordering.
 * - `preferences[].disagreement_id`: the model copies the id from the disagreements list it is shown. When it
 *   is missing or unknown we fall back to a normalised text match of `conflict` against `point`, and WARN.
 *   A preference that matches nothing keeps no id (the panel renders it as its own card, never drops it).
 * - `unresolved_question_themes`: a parallel array beside the unchanged `unresolved_questions: string[]`
 *   (same length, '' for no theme), so every existing reader of the questions keeps working. The model
 *   returns `{question, theme}` objects; this module splits them. Absent when no question has a theme.
 *
 * - `cruxes[].disagreement_id` and `unresolved_question_disagreement_ids` (t/1155): the model names the dispute a
 *   crux or an open question belongs to by `disagreement_ref`, the 1-based position of that dispute in the
 *   `areas_of_disagreement` list it wrote in the same call. `linkDisagreementRefs` maps it to the dispute's id and
 *   drops (with a WARN) anything that is not an integer inside the list. Agreements get no link.
 *
 * Everything is optional: debates saved before t/808 have none of it and stay readable.
 */

import { matchPointIndex } from './synthesisView.js';

type Item = Record<string, unknown>;
type Warn = (operation: string, problem: string, recovery: string) => void;

const isItem = (v: unknown): v is Item => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Give every disagreement a unique string `id`. Keeps a valid, unique id already present; otherwise assigns
 * the next free `d<n>`, counting up from 1 and skipping ids already in use (so with no existing ids it is the
 * item's 1-based position, but an item after a kept id may get a different n). Mutates the items; returns how
 * many were assigned.
 */
export function assignDisagreementIds(disagreements: unknown): number {
  if (!Array.isArray(disagreements)) return 0;
  const used = new Set<string>();
  const items = disagreements.filter(isItem);
  for (const d of items) {
    if (typeof d.id === 'string' && d.id.trim() !== '' && !used.has(d.id)) used.add(d.id);
    else delete d.id;
  }
  let assigned = 0;
  let n = 0;
  for (const d of items) {
    if (typeof d.id === 'string') continue;
    do n++; while (used.has(`d${n}`));
    d.id = `d${n}`;
    used.add(`d${n}`);
    assigned++;
  }
  return assigned;
}

export interface PreferenceLinkCounts { total: number; kept: number; matched: number; unmatched: number }

/**
 * Make every preference's `disagreement_id` point at a real disagreement id. A model-given id that exists is
 * kept; a missing or unknown one is replaced by a text match, or dropped when nothing matches. One WARN per
 * synthesis when any preference needed the fallback. Mutates the items.
 */
export function linkPreferencesToDisagreements(
  preferences: unknown,
  disagreements: unknown,
  warn?: Warn,
): PreferenceLinkCounts {
  const counts: PreferenceLinkCounts = { total: 0, kept: 0, matched: 0, unmatched: 0 };
  if (!Array.isArray(preferences)) return counts;
  const ds = (Array.isArray(disagreements) ? disagreements : []).filter(isItem).filter(d => typeof d.id === 'string');
  const ids = new Set(ds.map(d => d.id as string));
  for (const p of preferences) {
    if (!isItem(p)) continue;
    counts.total++;
    if (typeof p.disagreement_id === 'string' && ids.has(p.disagreement_id)) { counts.kept++; continue; }
    delete p.disagreement_id;
    const at = typeof p.conflict === 'string' ? matchPointIndex(p.conflict, ds.map(d => (typeof d.point === 'string' ? d.point : ''))) : -1;
    const id = at >= 0 ? (ds[at].id as string) : undefined;
    if (id) { p.disagreement_id = id; counts.matched++; } else counts.unmatched++;
  }
  if (counts.matched + counts.unmatched > 0) {
    warn?.(
      'Synthesis preferences link',
      `disagreement_id missing or unknown on ${counts.matched + counts.unmatched} of ${counts.total} preferences; ${counts.matched} matched by text, ${counts.unmatched} left unlinked`,
      'Preferences keep their free-text conflict; the panel shows unlinked ones as their own card',
    );
  }
  return counts;
}

/**
 * Split model-returned unresolved questions (`string` or `{question, theme?}`) into the stored shape:
 * `unresolved_questions` stays `string[]`; `unresolved_question_themes` is added only when at least one
 * question has a theme. An entry in neither shape is kept as it is (never dropped) with no theme.
 * Mutates `data`; returns the number of questions that carry a theme.
 */
export function splitUnresolvedQuestions(data: Item): number {
  const raw = data.unresolved_questions;
  if (!Array.isArray(raw)) return 0;
  const questions: unknown[] = [];
  const themes: string[] = [];
  const disputeIds: string[] = [];
  for (const q of raw) {
    if (isItem(q) && typeof q.question === 'string') {
      questions.push(q.question);
      themes.push(typeof q.theme === 'string' ? q.theme.trim() : '');
      disputeIds.push(typeof q.disagreement_id === 'string' ? q.disagreement_id : '');
    } else {
      questions.push(q);
      themes.push('');
      disputeIds.push('');
    }
  }
  data.unresolved_questions = questions;
  // t/1155: parallel to the questions like the themes; absent when no question links to a dispute.
  if (disputeIds.some(id => id !== '')) data.unresolved_question_disagreement_ids = disputeIds;
  else delete data.unresolved_question_disagreement_ids;
  const themed = themes.filter(t => t !== '').length;
  if (themed > 0) data.unresolved_question_themes = themes;
  else delete data.unresolved_question_themes;
  return themed;
}

/** A transcript entry as the statement-link validator needs it (t/847). */
export interface StatementRef { id: string; speaker: string }

export interface StatementLinkCounts { total: number; kept: number; dropped: number }

/** The entry a position's `entry_id` label names, if it was spoken by that position's camp; else why not. */
function checkStatement(p: Item, transcript: readonly StatementRef[]): { id: string } | { camp: string; why: string } {
  const camp = typeof p.pover === 'string' ? p.pover.trim().toLowerCase() : '';
  const m = typeof p.entry_id === 'string' ? STATEMENT_LABEL.exec(p.entry_id.trim()) : null;
  if (!m) return { camp, why: 'is not a statement id' };
  const entry = transcript[Number(m[1]) - 1];
  if (!entry) return { camp, why: 'names no statement in this debate' };
  if (camp === '' || entry.speaker.toLowerCase() !== camp) return { camp, why: `is a statement by ${entry.speaker}` };
  return { id: entry.id };
}

export const STATEMENT_LABEL = /^\[?S(\d+)\]?$/i;

/**
 * Turn each disagreement position's model-given `entry_id` (a statement label like `S12`: the 1-based index in
 * the full transcript, the label the prompt and the transcript view show) into the entry's real id, after
 * checking the entry exists and was spoken by that position's camp (spec §13.9, t/847). Anything else is
 * dropped, never guessed, with one WARN per dropped id naming the dispute and camp. A position with no
 * `entry_id` is left alone. Run after `assignDisagreementIds` so the WARN can name the dispute. Mutates the items.
 */
export function linkPositionsToStatements(
  disagreements: unknown,
  transcript: readonly StatementRef[],
  warn?: Warn,
): StatementLinkCounts {
  const counts: StatementLinkCounts = { total: 0, kept: 0, dropped: 0 };
  if (!Array.isArray(disagreements)) return counts;
  disagreements.forEach((d, i) => {
    if (!isItem(d) || !Array.isArray(d.positions)) return;
    const dispute = typeof d.id === 'string' ? d.id : `#${i + 1}`;
    for (const p of d.positions) {
      if (!isItem(p) || p.entry_id === undefined || p.entry_id === null) continue;
      counts.total++;
      const raw = p.entry_id;
      const check = checkStatement(p, transcript);
      if ('id' in check) {
        p.entry_id = check.id;
        counts.kept++;
        continue;
      }
      delete p.entry_id;
      counts.dropped++;
      warn?.(
        'Synthesis position statement link',
        `dispute ${dispute}, camp ${check.camp || '(none)'}: entry_id ${JSON.stringify(raw).slice(0, 40)} ${check.why}`,
        'Dropped the id; this side of the dispute shows no transcript link',
      );
    }
  });
  return counts;
}

export interface DisagreementRefCounts { total: number; linked: number; dropped: number }

/**
 * t/1155: turn each crux's and each open question's model-given `disagreement_ref` (the 1-based position of its
 * dispute in this call's `areas_of_disagreement`) into `disagreement_id` on the item. Run after
 * `assignDisagreementIds` and BEFORE `splitUnresolvedQuestions` (which turns the question objects into strings and
 * carries the id into `unresolved_question_disagreement_ids`). A ref that is not an integer, or is outside the list,
 * is dropped and counted: a missing link is better than a wrong one. The raw `disagreement_ref` is always removed.
 * One WARN says how many were dropped. Mutates `data`.
 */
export function linkDisagreementRefs(data: Item, warn?: Warn): DisagreementRefCounts {
  const disputes = Array.isArray(data.areas_of_disagreement) ? data.areas_of_disagreement.filter(isItem) : [];
  const counts: DisagreementRefCounts = { total: 0, linked: 0, dropped: 0 };
  const link = (item: Item): void => {
    if (!('disagreement_ref' in item)) return;
    const ref = item.disagreement_ref;
    delete item.disagreement_ref;
    if (ref === null || ref === undefined || ref === '') return; // the model said "none"
    counts.total++;
    const n = typeof ref === 'number' ? ref : typeof ref === 'string' && /^\d+$/.test(ref.trim()) ? Number(ref.trim()) : NaN;
    const target = Number.isInteger(n) && n >= 1 ? disputes[n - 1] : undefined;
    if (target && typeof target.id === 'string') { item.disagreement_id = target.id; counts.linked++; } else counts.dropped++;
  };
  if (Array.isArray(data.cruxes)) for (const c of data.cruxes) if (isItem(c)) link(c);
  if (Array.isArray(data.unresolved_questions)) for (const q of data.unresolved_questions) if (isItem(q)) link(q);
  if (counts.dropped > 0) {
    warn?.(
      'Synthesis disagreement links',
      `${counts.dropped} of ${counts.total} crux/question disagreement_ref values were not a position in the ${disputes.length}-item disagreement list`,
      'Those items keep no dispute link; the rest are linked',
    );
  }
  return counts;
}
