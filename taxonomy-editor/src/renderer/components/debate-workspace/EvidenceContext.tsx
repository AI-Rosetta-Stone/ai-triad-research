// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3167: the debate's evidence items, read once for the workspace and shared by the outline entry, the Evidence page and each statement's link, so their counts agree.
// t/3169#6 (TL ruling): a published community copy keeps its diagnostics in a separate file of up to 25 MB. Opening the debate fetches nothing; the fetch starts when
// the reader opens Evidence (the page calls `request`), and until then there are no counts and no statement links.

import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useCommunityDiagnostics, type CommunityDiagnosticsState } from '../debate-diagnostics/community/useCommunityDiagnostics';
import { isPublishedCommunityCopy } from '../../hooks/useDebateStore/shared/compressionTrigger';
import type { DebateSession } from '../../types/debate';
import { evidenceOfDebate, type EvidenceOfDebate } from './evidenceOfDebate';

export interface EvidenceState {
  evidence: EvidenceOfDebate;
  /** A published community copy whose diagnostics are fetched only on request: the Evidence view exists, without a count. */
  published: boolean;
  /** The fetch has been asked for (the reader opened Evidence). */
  requested: boolean;
  fetch: CommunityDiagnosticsState;
  /** The copy was listed as published but its diagnostics file is gone. */
  gone: boolean;
  /** t/3306: the server's per-statement counts on a published copy, known before any fetch; null when the copy carries none. */
  counts: EvidenceCounts | null;
  request: () => void;
  retry: () => void;
}

export interface EvidenceCounts { total: number; byEntry: ReadonlyMap<string, number> }

const NONE: EvidenceState = { evidence: evidenceOfDebate(null), published: false, requested: false, fetch: 'idle', gone: false, counts: null, request: () => {}, retry: () => {} };

export const EvidenceContext = createContext<EvidenceState>(NONE);

/** The public item's `evidence_counts` ({} = published with no evidence; absent = published before the field, or without diagnostics). Positive whole numbers only. */
export function evidenceCountsOf(debate: DebateSession | null): EvidenceCounts | null {
  const raw = (debate as { evidence_counts?: unknown } | null)?.evidence_counts;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const byEntry = new Map<string, number>();
  let total = 0;
  for (const [id, n] of Object.entries(raw)) {
    if (typeof n === 'number' && Number.isInteger(n) && n > 0) { byEntry.set(id, n); total += n; }
  }
  return { total, byEntry };
}

/** How many items to show for a statement: the loaded items, else the server's count. */
export function useStatementEvidenceCount(entryId: string): number {
  const { evidence, counts } = useContext(EvidenceContext);
  return evidence.byEntry.get(entryId)?.length ?? counts?.byEntry.get(entryId) ?? 0;
}

/** The evidence items of one statement (none for an opening, an intervention or a debate with no evidence stage). */
export function useStatementEvidence(entryId: string) {
  return useContext(EvidenceContext).evidence.byEntry.get(entryId);
}

function isPublishedPending(debate: DebateSession | null): boolean {
  if (!debate || !isPublishedCommunityCopy(debate)) return false;
  if ((debate as { diagnostics_status?: unknown }).diagnostics_status !== 'published') return false;
  return Object.keys(debate.diagnostics?.entries ?? {}).length === 0;
}

/** t/3262: the Evidence view is available while the debate is not loaded yet (its answer is unknown), so a direct ?view=evidence link is kept; once loaded it needs items or a published copy. */
export function evidenceAvailability(debate: DebateSession | null | undefined, state: Pick<EvidenceState, 'evidence' | 'published'>): { available: boolean; count: number } {
  return { available: !debate || state.evidence.total > 0 || state.published, count: state.evidence.total };
}

export function useEvidenceState(debate: DebateSession | null | undefined): EvidenceState {
  const source = debate ?? null;
  const published = isPublishedPending(source);
  const [requestedFor, setRequestedFor] = useState<string | null>(null);
  const requested = !published || requestedFor === source?.id;
  // Until asked, the hook gets no debate, so it makes no call.
  const { debate: full, state, retry } = useCommunityDiagnostics(requested ? source : null);
  const evidence = useMemo(() => evidenceOfDebate(requested ? (full ?? source) : source), [requested, full, source]);
  const request = useCallback(() => { if (source) setRequestedFor(source.id); }, [source]);
  const gone = published && requested && (full as { diagnostics_status?: unknown } | null)?.diagnostics_status === 'not_published';
  const counts = useMemo(() => (published ? evidenceCountsOf(source) : null), [published, source]);
  return useMemo(() => ({ evidence, published, requested: published && requested, fetch: state, gone, counts, request, retry }), [evidence, published, requested, state, gone, counts, request, retry]);
}
