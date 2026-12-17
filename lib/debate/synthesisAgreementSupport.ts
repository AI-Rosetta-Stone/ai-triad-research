// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2527 (t/2525 step B, CL pilot design t/2525#2): the deterministic check of `areas_of_agreement[].support`.
 * The model gives, per agreement point, one item per debater named in `povers`: `{ pover, entry_id, quote }`, the quote copied from ONE statement by that debater.
 * The unit is the ITEM, not the point (t/2430 showed that downgrading a whole entry for one bad camp inflated the failure rate). Per item:
 *  - `pover` must be one of the point's `povers`, else the item is dropped;
 *  - `entry_id` must be a statement label (`S12`), else dropped;
 *  - the quote (curly and straight quotes read alike) must be at least {@link MIN_QUOTE_WORDS} words and a substring of a statement BY THAT pover;
 *  - a quote that is not in the named statement but is in another statement by the same pover is RELOCATED to the first such statement (WARN, counted);
 *  - otherwise the item is dropped (WARN, counted).
 * A dropped item never touches the point: the point and its `povers` stay, only verified items are kept. `entry_id` becomes the entry's real id on a kept item.
 * Run after `linkStatementsWhenLabelled`. Mutates `data.areas_of_agreement`. With the option off, a `support` the model sent anyway is removed (it was not asked for).
 */

import { STATEMENT_LABEL } from './synthesisLinks.js';
import { MIN_QUOTE_WORDS, placeQuote, relocationNote, type SharedConditionEntry } from './synthesisSharedCondition.js';

type Item = Record<string, unknown>;
type Warn = (operation: string, problem: string, recovery: string) => void;
const isItem = (v: unknown): v is Item => !!v && typeof v === 'object' && !Array.isArray(v);

/** One support item, as the model writes it and as it is kept (`entry_id` is the real transcript entry id once validated). */
export interface AgreementSupportItem { pover: string; entry_id: string; quote: string }

/** `claimed` items the model returned; `kept` = verified (including `relocated`); `dropped` = failed. claimed = kept + dropped. */
export interface AgreementSupportCounts { claimed: number; kept: number; relocated: number; dropped: number }

const OPERATION = 'Synthesis agreement support';

/** The checked item, or the reason it fails. A relocation carries the WARN text. */
function checkItem(raw: unknown, povers: readonly string[], entries: readonly SharedConditionEntry[]): { item: AgreementSupportItem; relocated?: string } | string {
  if (!isItem(raw)) return 'a support item is not an object';
  const pover = typeof raw.pover === 'string' ? raw.pover.trim().toLowerCase() : '';
  if (pover === '') return 'a support item names no pover';
  if (!povers.includes(pover)) return `${pover}: not one of the point's povers`;
  const quote = typeof raw.quote === 'string' ? raw.quote : '';
  if (quote.replace(/\s+/g, ' ').trim().split(' ').filter(w => w !== '').length < MIN_QUOTE_WORDS) return `${pover}: the quote is shorter than ${MIN_QUOTE_WORDS} words`;
  const label = typeof raw.entry_id === 'string' ? STATEMENT_LABEL.exec(raw.entry_id.trim()) : null;
  if (!label) return `${pover}: entry_id is not a statement id`;
  const placed = placeQuote({ pov: pover, needs: 'true', quote, label }, entries);
  if (typeof placed === 'string') return placed;
  const item = { pover, entry_id: placed.camp.entry_id, quote: placed.camp.quote };
  return placed.relocation ? { item, relocated: relocationNote(placed.relocation) } : { item };
}

const pointHead = (point: Item): string => (typeof point.point === 'string' ? JSON.stringify(point.point.slice(0, 60)) : '(no point)');

/** The povers of an agreement point, lower-cased; a point with none has no one to cite. */
const poversOf = (point: Item): string[] => (Array.isArray(point.povers) ? point.povers.filter((p): p is string => typeof p === 'string').map(p => p.trim().toLowerCase()) : []);

function checkPoint(point: Item, entries: readonly SharedConditionEntry[], counts: AgreementSupportCounts, warn?: Warn): void {
  if (!Array.isArray(point.support)) { delete point.support; return; }
  const povers = poversOf(point);
  const kept: AgreementSupportItem[] = [];
  for (const raw of point.support) {
    counts.claimed++;
    const r = checkItem(raw, povers, entries);
    if (typeof r === 'string') {
      counts.dropped++;
      warn?.(OPERATION, `point ${pointHead(point)}: ${r}`, 'Dropped this support item; the point and its other items are unaffected');
      continue;
    }
    counts.kept++;
    kept.push(r.item);
    if (r.relocated) {
      counts.relocated++;
      warn?.(OPERATION, `point ${pointHead(point)}: ${r.relocated}`, 'Kept the item with the id of the statement the quote is really in');
    }
  }
  point.support = kept;
}

export function validateAgreementSupport(agreements: unknown, entries: readonly SharedConditionEntry[], enabled: boolean, warn?: Warn): AgreementSupportCounts {
  const counts: AgreementSupportCounts = { claimed: 0, kept: 0, relocated: 0, dropped: 0 };
  if (!Array.isArray(agreements)) return counts;
  for (const a of agreements) {
    if (!isItem(a)) continue;
    if (!enabled) { delete a.support; continue; }
    checkPoint(a, entries, counts, warn);
  }
  if (enabled && counts.claimed > 0) {
    warn?.(OPERATION, `claimed ${counts.claimed}, kept ${counts.kept}, relocated ${counts.relocated}, dropped ${counts.dropped}`, 'Summary of this synthesis; no action');
  }
  return counts;
}
