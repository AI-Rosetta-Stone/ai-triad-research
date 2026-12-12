// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The evidence text of a claim (t/1272, W8). The claim index holds each cited segment as offsets and a hash, not text; the text
 * is the slice of the document's canonical.txt (resolved by claims/canonicalPath.ts for the run current.json names).
 *
 * The offsets and the hashes are over the LINE-FEED-NORMALISED text: the file on a Windows working tree has CRLF and slices wrong
 * raw (measured: 0 of 215 hashes match raw, 215 of 215 after normalising). Every slice is checked against its recorded hash, and a
 * mismatch is an error: the index and the canonical text are not the same snapshot, and a quote that is not the cited text must not be shown.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../errors.js';
import type { EvidenceItem } from '../../extraction/claimJudge.js';
import { readCanonicalFile } from '../../claims/canonicalPath.js';

export interface EvidenceRef { segmentId: string; start: number | null; end: number | null; textSha256: string }
export interface EvidenceClaim { claimId: string; docId: string; evidence: readonly EvidenceRef[] }

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

function fail(goal: string, problem: string, nextSteps: string[]): never {
  throw new ActionableError({ goal, problem, location: 'claimMapping/evidence', nextSteps });
}

/**
 * The canonical text of a document's current run, line feeds normalised; null when the document has no run. The path comes
 * from the one resolver (claims/canonicalPath.ts, t/2037): the sources layout first when `sourcesRoot` is given, then the old
 * data path with a WARN.
 */
export function loadCanonical(dataRoot: string, docId: string, sourcesRoot: string | null = null): string | null {
  const currentFile = path.join(dataRoot, 'claims', 'v2', docId, 'current.json');
  if (!fs.existsSync(currentFile)) return null;
  const runId = (JSON.parse(fs.readFileSync(currentFile, 'utf8')) as { run_id?: unknown }).run_id;
  if (typeof runId !== 'string' || runId === '') return null;
  const found = readCanonicalFile({ docId, runId, sourcesRoot, dataRoot });
  return found === null ? null : found.text.replace(/\r\n/g, '\n');
}

/** Cut one cited segment, or fail closed. */
export function sliceEvidence(canonical: string, ref: EvidenceRef, docId: string): string {
  if (ref.start === null || ref.end === null) {
    fail(`Read the evidence of ${docId} ${ref.segmentId}`, 'The record has no offsets for this segment', ['Rebuild the claim index from the current run', 'Or leave this claim out of the mapping']);
  }
  const text = canonical.slice(ref.start, ref.end);
  if (sha256(text) !== ref.textSha256) {
    fail(`Read the evidence of ${docId} ${ref.segmentId}`, `The text at ${ref.start}-${ref.end} does not match its recorded hash: the index and canonical.txt are not the same snapshot`, ['Rebuild the claim index from the current run (lib/claims/claimIndexCli.ts)', 'Check that current.json names the run the index was built from']);
  }
  return text;
}

/** A reader over a data root: documents are loaded once. The evidence of a claim, one item per cited segment. */
export function createEvidenceReader(dataRoot: string, sourcesRoot: string | null = null): (claim: EvidenceClaim) => Promise<EvidenceItem[]> {
  const docs = new Map<string, string>();
  return async claim => {
    let canonical = docs.get(claim.docId);
    if (canonical === undefined) {
      const loaded = loadCanonical(dataRoot, claim.docId, sourcesRoot);
      if (loaded === null) fail(`Read the evidence of claim ${claim.claimId}`, `No canonical.txt for document ${claim.docId} under ${dataRoot}`, ['Check the data root (AI_TRIAD_DATA_ROOT, .aitriad.json)', 'Check claims/v2/<doc>/current.json']);
      canonical = loaded;
      docs.set(claim.docId, canonical);
    }
    return claim.evidence.map(ref => ({ id: ref.segmentId, text: sliceEvidence(canonical!, ref, claim.docId) }));
  };
}
