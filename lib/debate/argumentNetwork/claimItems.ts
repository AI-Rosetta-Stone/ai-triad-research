// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Which of the items a statement cited each of its claims is itself about (t/3550).
 *
 * A claim's `taxonomy_refs` is the whole turn's citation list, so a lost claim could
 * not be tied to an item. The extraction call that already runs is shown the cited
 * items and names, per claim, the ones the claim is about (`about_refs`).
 *
 * Renderer-reachable: must stay fs-free.
 */

import { getGlobalRecorder } from '../../flight-recorder/index.js';

export interface CitedItem {
  id: string;
  label: string;
  description: string;
}

/** Only items with a BDI category are debate-tested; situation ids are not offered. */
export function citedItemsFor(
  refIds: readonly string[],
  nodes: ReadonlyArray<{ id: string; label: string; description: string; category?: string }>,
): CitedItem[] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const items: CitedItem[] = [];
  for (const id of new Set(refIds)) {
    const node = byId.get(id);
    if (node && (node.category === 'Beliefs' || node.category === 'Desires' || node.category === 'Intentions')) {
      items.push({ id: node.id, label: node.label, description: node.description });
    }
  }
  return items;
}

const FIRST_SENTENCE_MAX = 200;

function firstSentence(description: string): string {
  const line = description.split('\n')[0].trim();
  const end = line.search(/\.(\s|$)/);
  const sentence = end === -1 ? line : line.slice(0, end + 1);
  return sentence.length > FIRST_SENTENCE_MAX ? `${sentence.slice(0, FIRST_SENTENCE_MAX)}…` : sentence;
}

/**
 * The attribution block of the extraction prompts. Empty when there is nothing to
 * attribute to, so the prompt is then exactly the one without attribution.
 */
export function citedItemsBlock(items: readonly CitedItem[] | undefined): string {
  if (!items || items.length === 0) return '';
  const list = items.map(i => `  ${i.id}: ${i.label} — ${firstSentence(i.description)}`).join('\n');
  return `
ITEMS THE SPEAKER CITED FOR THIS STATEMENT (id: label — first sentence):
${list}

ATTRIBUTION: do this after the claims are decided. It must not change which claims you extract, their text, or any other field.
Every claim object also carries "about_items": an array of the ids above that the claim is ITSELF about, meaning the claim states, applies or defends what that item says. A shared topic or word is not enough. Most claims are about one item or none. Use [] when the claim is about none of them. Never use an id that is not listed above.
`;
}

/**
 * The claim's own items as the model returned them, limited to the cited list.
 *
 * `undefined` means not recorded (no cited list was given to this extraction, or the
 * model left the field out); `[]` means the claim is about none of them. The two are
 * different: an unrecorded claim says nothing about any item.
 */
export function readAboutRefs(
  aboutItems: unknown,
  citedIds: readonly string[] | undefined,
  claimText: string,
  /** Redirects a superseded id to the one that replaced it, as `taxonomy_refs` are. */
  resolveRef?: (id: string) => string,
): string[] | undefined {
  if (citedIds === undefined) return undefined;
  if (citedIds.length === 0) return [];
  if (!Array.isArray(aboutItems)) return undefined;
  const cited = new Set(citedIds);
  const kept = aboutItems.filter((id): id is string => typeof id === 'string' && cited.has(id));
  const dropped = aboutItems.filter(id => typeof id !== 'string' || !cited.has(id));
  if (dropped.length > 0) {
    const message = `[claim-items] dropped ids that the statement did not cite: ${JSON.stringify(dropped).slice(0, 200)} (claim "${claimText.slice(0, 80)}")`;
    console.warn(message);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'argument-network', level: 'warn', message });
  }
  return [...new Set(resolveRef ? kept.map(resolveRef) : kept)];
}
