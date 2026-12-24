// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The kinds of link in `source_index.json`, the node-to-source index PowerShell's `Build-NodeSourceIndex` writes. `citation`
 * (t/3148, D-147) is a document the node cites itself: it has a source_id and no quote, position or evidence level. It counts
 * as CITED, never as evidenced, so anything that counts links filters on `link_source`.
 *
 * Order (t/3148#4): the readers handle `citation` before the builder writes one.
 */
export const NODE_SOURCE_LINK_KINDS = ['key_point', 'factual_claim', 'citation'] as const;
export type NodeSourceLinkKind = (typeof NODE_SOURCE_LINK_KINDS)[number];

/** True when a link is a passage of a summarised document. An unknown kind is not evidence. */
export function isEvidenceLink(linkSource: string): boolean {
  return linkSource === 'key_point' || linkSource === 'factual_claim';
}

/** What backs a node (D-147). Computed from its links, never stored on the node. */
export type NodeSourceState = 'evidenced' | 'cited' | 'none';

/**
 * A node's state from its entries in the index: `evidenced` with at least one passage, else `cited` with any other link, else
 * `none`. A link kind this build does not know counts as cited, so a node is never marked as unsourced by mistake.
 * Cases shared with PowerShell: nodeSourceState.cases.json (t/3206).
 */
export function nodeSourceState(links: readonly { link_source?: unknown }[] | null | undefined): NodeSourceState {
  if (!links || links.length === 0) return 'none';
  return links.some((l) => typeof l.link_source === 'string' && isEvidenceLink(l.link_source)) ? 'evidenced' : 'cited';
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * True when an index can tell a cited node from an unsourced one: its `totals.byLinkSource` has a `citation` count, even 0. An
 * index built before citation links, or a missing or unreadable one, cannot, and `none` from it may really be cited.
 */
export function indexDistinguishesCited(index: unknown): boolean {
  if (!isObject(index) || !isObject(index.totals) || !isObject(index.totals.byLinkSource)) return false;
  return typeof index.totals.byLinkSource.citation === 'number';
}
