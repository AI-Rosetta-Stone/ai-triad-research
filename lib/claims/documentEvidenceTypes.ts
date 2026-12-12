// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The dual-format document evidence contract (t/1423, design §4.4; types approved by the TL in t/1423#5).
 *
 * One read layer (documentEvidence.ts, t/1424) returns one `DocumentEvidence` per document, from the v2 claims store
 * (`claims/v2/<docId>/`) or from the old summaries, and says which (`format`). Screens, the bridge, the IPC handler and
 * the REST route build against these types only; none of them knows the file layouts. TYPES ONLY: no runtime code.
 *
 * The v2 field names come from the frozen schema contract (t/1408#2, #5): full-word enums, claim_id,
 * evidence spans into canonical.txt, current.json under claims/v2/<doc_id>/, runs under runs/<run_id>/.
 */

import type { Verbatim } from '../sourceIndex/types.js';

/** Which format this document's evidence came from. One name; screens never infer it from the data's shape. */
export type EvidenceFormat = 'claims' | 'legacy';

/** v2 statuses plus 'legacy' for an old key point or factual claim.
 *  A default call returns only accepted, unjudged and legacy; 'rejected' and 'unresolved' come back only with
 *  `includeRejected` (diagnostics, the Evidence tab). */
export type EvidenceStatus = 'accepted' | 'unjudged' | 'unresolved' | 'rejected' | 'legacy';

/** v2 `attribution`; absent on legacy items. */
export type Attribution = 'document' | 'reported_endorsed' | 'reported_disputed' | 'reported_neutral';

/** A span of the run's canonical.txt (v2). */
export interface EvidenceSpan {
  segmentId: string;
  /** Offsets into runs/<run_id>/canonical.txt. */
  start: number;
  end: number;
  /** canonical.txt.substring(start, end): the passage, so a screen needs no second read. */
  text: string;
  /** From claims.jsonl evidence[].text_sha256. For a truncated span this is the hash of the FULL passage, not of `text`. */
  textSha256: string;
  /** DISPLAY end (t/1778, TL ruling t/1598#4): `end` extended at read time to the next sentence terminal in canonical.txt, never past the
   *  next paragraph break, because a stored span can end mid-sentence. Always >= `end`; equal to `end` when the span already ends at a
   *  terminal. `start`, `end` and `text` stay exactly as stored. Set by the read layer on every v2 span; absent on a span from an older
   *  producer (use `end`). Offsets are UTF-16, like the stored ones. */
  displayEnd?: number;
  /** canonical.txt.substring(start, displayEnd): what a screen shows. Present with `displayEnd`. The server caps it like `text`. */
  displayText?: string;
  /** Set only by the server, for an anonymous hosted caller: `text` was cut to a length cap (Security's review, t/1427), so a
   *  screen can say the passage is shortened. Absent means the text is whole. The read layer itself never sets it. */
  truncated?: boolean;
}

/** The old-format passage as stored today: a key point's verbatim (string or spans, t/1222) plus its context line. */
export interface LegacyPassage {
  verbatim: Verbatim | null;
  excerptContext: string | null;
}

/** A link from an item to a taxonomy node, decided by the read layer from data, never by a screen. */
export interface NodeLink {
  nodeId: string;
  /** 'stance' ONLY when the run manifest records the stance pass as shipped (it passed pilot rule P3) AND a stance row
   *  exists for this pair. Otherwise 'related': the top embedding candidate with cosine at or above 0.45. Below 0.45 the
   *  item has no link at all. */
  kind: 'stance' | 'related';
  /** Only when kind === 'stance'. */
  stance?: 'supports' | 'disputes' | 'qualifies' | 'mentions';
  /** v2: the embedding cosine. null for a legacy link, which the old pipeline stored without a score. */
  cosine: number | null;
}

export interface EvidenceItem {
  /** v2: claim_id (<doc>@<span_key>#<ordinal>). Legacy: '<docId>#<pov code>-kp-<n>' or '<docId>#fc-<n>', the same keys
   *  the mention index uses after 'summary:'. */
  id: string;
  /** 'claim' for v2; 'key_point' and 'factual_claim' for legacy. */
  kind: 'claim' | 'key_point' | 'factual_claim';
  /** v2: the proposition. Legacy: the point or the claim. */
  text: string;
  status: EvidenceStatus;
  /** v2 only. */
  attribution?: Attribution;
  /** v2 only. */
  type?: 'empirical' | 'normative' | 'strategic';
  /** v2 only. */
  speechAct?: 'assertion' | 'hypothetical' | 'definition' | 'assumption';
  /** v2: the evidence spans. Legacy: []. */
  spans: EvidenceSpan[];
  /** Legacy only. */
  legacyPassage?: LegacyPassage;
  /** The best link, or null. */
  nodeLink: NodeLink | null;
  /** Ranks 2 and 3 for v2, or the further linked nodes of a legacy factual claim; [] when none. */
  otherNodeLinks: NodeLink[];
  /** Legacy-only fields today's screens still show (SummariesTab, LinkedNodePreview); absent for v2. */
  legacy?: {
    pov?: 'accelerationist' | 'safetyist' | 'skeptic';
    category?: string;
    stance?: string;
    extractionConfidence?: number;
    claimLabel?: string;
    docPosition?: string;
  };
}

/** Why a document expected to be v2 was served as legacy. */
export type FallbackReason = 'no_v2_run' | 'aborted_run' | 'checks_failed' | 'unreadable_v2' | 'canonical_mismatch' | 'no_evidence';

export interface DocumentEvidence {
  docId: string;
  format: EvidenceFormat;
  /** Format 'claims'. */
  runId?: string;
  /** Format 'legacy': the summary's taxonomy_version and generated_at. */
  summaryVersion?: string;
  /** Whether the run's manifest records the stance pass as shipped; decides which label set a screen uses. false for legacy. */
  stanceShipped: boolean;
  items: EvidenceItem[];
  /** Present when v2 was expected but not used: why the document fell back (also logged as a WARN with docId and reason). */
  fallback?: { reason: FallbackReason; detail?: string };
}

/** Injected file access: local fs for Electron, hosted storage for the server. `null` = the file does not exist; a thrown
 *  error = an I/O failure. Paths are relative to the data root, e.g. 'claims/v2/<docId>/current.json'. */
export interface EvidenceReader {
  readText(relPath: string): Promise<string | null>;
}

export interface EvidenceOptions {
  /** Diagnostics (the Evidence tab) only: also return rejected and unresolved claims. */
  includeRejected?: boolean;
  /** Reads canonical.txt from the sources layout (<doc>/derived/<run>/canonical.txt); when absent, or when the file is missing there, the old data path is used (with a WARN only when a sources reader was given) (t/2037). */
  sourcesReader?: EvidenceReader;
  /** Where WARN lines go; default console.warn. */
  warn?: (line: string) => void;
}
