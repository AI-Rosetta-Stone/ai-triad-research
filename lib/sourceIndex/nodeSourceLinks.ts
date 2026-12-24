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
