// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2253 (t/2252): the stored round titles as a lookup by the round's first entry id. The shape is Debate Engine's (t/2252#3, approved by the TL):
// `session.round_titles.items: { entry_id, round, title }[]`, one per speaker cycle, `entry_id` = the cycle's first entry. What is read from storage
// is checked here and shown as plain text only: an item without a string entry_id or a non-blank string title is ignored, and a title is cut at 80
// characters (the writer's own limit is 60) so a stored value cannot stretch the outline.

const MAX_TITLE = 80;

export interface RoundTitlesLike {
  items?: readonly { entry_id?: unknown; title?: unknown }[] | null;
}

export function roundTitleMap(roundTitles: RoundTitlesLike | null | undefined): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const items = roundTitles?.items;
  if (!Array.isArray(items)) return out;
  for (const it of items) {
    if (typeof it?.entry_id !== 'string' || typeof it.title !== 'string') continue;
    const title = it.title.replace(/\s+/g, ' ').trim();
    if (title !== '') out.set(it.entry_id, title.slice(0, MAX_TITLE));
  }
  return out;
}
