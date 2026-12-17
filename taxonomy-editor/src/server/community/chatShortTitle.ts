// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2539 (t/2491, TL ruling t/2491#2) and t/2546 (t/2494, op-eds, the same pattern): the short title of a COMMUNITY CHAT or OP-ED SET. A chat has `title` (the topic cut at 57 characters) and, once the AI has written
 * one, `short_title` with its `title_provenance` ('ai-drafted' | 'human-edited' | 'fallback') and `title_model`.
 *
 *   chatShortTitleFields     the three fields of a stored chat as the listing passes them: each rebuilt from a checked value, never the stored object.
 *   projectChatTitleValue    the same check for one key, on submit and on a read of one item.
 *   opEdListingTitleFields   an op-ed's listing fields: the same, plus the first complete member's `headline`.
 *   applyRenameField         an admin Rename of a chat or an op-ed writes `short_title` (provenance 'human-edited') and never touches `title`; other types write their own field.
 *   mayOverwriteShortTitle   the rule for every automatic writer (a backfill, a regenerate): a 'human-edited' short title is never overwritten.
 */

type Rec = Record<string, unknown>;

export const CHAT_TITLE_KEYS: readonly string[] = ['short_title', 'title_provenance', 'title_model'];
const PROVENANCES: ReadonlySet<string> = new Set(['ai-drafted', 'human-edited', 'fallback']);
const MAX_SHORT_TITLE = 80;
const MAX_MODEL = 100;
const MODEL_ID = /^[A-Za-z0-9._:/-]+$/;

const plain = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return s === '' ? undefined : s;
};

/** One of the three keys, checked: a plain short title (whitespace collapsed, at most 80 characters), a known provenance, a model id. Undefined drops the key. */
export function projectChatTitleValue(key: string, value: unknown): string | undefined {
  if (key === 'short_title') return plain(value, MAX_SHORT_TITLE);
  if (key === 'title_provenance') return typeof value === 'string' && PROVENANCES.has(value) ? value : undefined;
  if (key === 'title_model') { const m = plain(value, MAX_MODEL); return m !== undefined && MODEL_ID.test(m) ? m : undefined; } // a model id only: submitter text never goes public here
  return undefined;
}

/** The listing fields of a stored chat: only a valid short title is listed with its provenance and model; without one there is nothing to describe. */
export function chatShortTitleFields(parsed: Rec): Rec {
  const short = projectChatTitleValue('short_title', parsed.short_title);
  if (short === undefined) return {};
  const provenance = projectChatTitleValue('title_provenance', parsed.title_provenance);
  const model = projectChatTitleValue('title_model', parsed.title_model);
  return { short_title: short, ...(provenance ? { title_provenance: provenance } : {}), ...(model ? { title_model: model } : {}) };
}

/** The longest headline an op-ed listing carries (t/2546); the full one is shown on hover. */
const MAX_HEADLINE = 300;

/** t/2546: an op-ed set's listing fields: the same checked short title fields as a chat, plus `headline`, the headline of the FIRST member whose status is 'complete'
 *  (a failed or cancelled voice has none to show). It is already public in the item's `opeds`; this only lifts it into the listing. */
export function opEdListingTitleFields(parsed: Rec): Rec {
  const members = Array.isArray(parsed.opeds) ? parsed.opeds as unknown[] : [];
  const first = members.find((m): m is Rec => typeof m === 'object' && m !== null && (m as Rec).status === 'complete' && plain((m as Rec).headline, MAX_HEADLINE) !== undefined);
  const headline = first ? plain(first.headline, MAX_HEADLINE) : undefined;
  return { ...chatShortTitleFields(parsed), ...(headline ? { headline } : {}) };
}

/** An admin rename: a chat's `short_title` becomes the new text, marked 'human-edited'; `title` is untouched. Any other field is the plain write. */
export function applyRenameField(item: Rec, field: 'title' | 'topic' | 'short_title', newTitle: string): void {
  item[field] = newTitle;
  if (field === 'short_title') item.title_provenance = 'human-edited';
}

/** False when an automatic writer must leave the short title alone: a human wrote it. */
export function mayOverwriteShortTitle(item: Rec): boolean {
  return item.title_provenance !== 'human-edited';
}
