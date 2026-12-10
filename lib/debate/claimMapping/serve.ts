// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Serving of step 7 (spec r5, t/1272): what a debater receives for a node. Only `accepted` claims with a direct relation are
 * served, with their quotes. D-64: no support or dispute label ships, so the relation is shown as `mentions` whichever
 * direction the judge found.
 *
 * Whose stance (spec step 7.5): a claim the document makes in its own voice is served as the document's position. A `reported_*`
 * claim carries its holder's stance (the claim text already names the holder, extraction rule 6) and is shown as the document
 * REPORTING it; it is shown as the document's own position only when `reported_endorsed`. An attribution this code does not
 * know is treated as reported: it is never presented as the document's own by default.
 */

import type { EvidenceItem } from '../../extraction/claimJudge.js';

export type Framing = 'document' | 'reported';

export function framingOf(attribution: string): Framing {
  return attribution === 'document' || attribution === 'reported_endorsed' ? 'document' : 'reported';
}

export interface ServedClaim {
  claimId: string;
  docId: string;
  /** The claim text (the repaired text when step 6 repaired it). */
  text: string;
  /** The cited evidence text, referent context left out. */
  quotes: string[];
  /** Always 'mentions' (D-64). */
  relation: 'mentions';
  framing: Framing;
  /** The sentence a prompt or a reader gets: the text, or the text introduced as a report of the document. */
  line: string;
}

/** The text a debater sees for one claim. */
export function servedLine(text: string, framing: Framing): string {
  return framing === 'document' ? text : `The document reports: ${text}`;
}

export function toServed(claim: { claimId: string; docId: string; attribution: string }, text: string, evidence: readonly EvidenceItem[]): ServedClaim {
  const framing = framingOf(claim.attribution);
  return {
    claimId: claim.claimId,
    docId: claim.docId,
    text,
    quotes: evidence.filter(e => e.referent !== true).map(e => e.text),
    relation: 'mentions',
    framing,
    line: servedLine(text, framing),
  };
}
