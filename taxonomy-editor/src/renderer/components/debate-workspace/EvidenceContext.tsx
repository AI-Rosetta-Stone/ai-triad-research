// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3167: the debate's evidence items, read once for the workspace and shared by the outline entry, the Evidence page and each statement's link, so their counts agree.
// A published community copy carries its diagnostics in a separate file: until it loads there are no items (so no entry and no link, no `Evidence (0)`, t/3168#3).

import { createContext, useContext, useMemo } from 'react';
import { useCommunityDiagnostics } from '../debate-diagnostics/community/useCommunityDiagnostics';
import type { DebateSession } from '../../types/debate';
import { evidenceOfDebate, type EvidenceOfDebate } from './evidenceOfDebate';

export interface EvidenceState {
  evidence: EvidenceOfDebate;
  /** A community copy's diagnostics are still loading: a saved Evidence page is kept, not dropped. */
  loading: boolean;
}

const NONE: EvidenceState = { evidence: evidenceOfDebate(null), loading: false };

export const EvidenceContext = createContext<EvidenceState>(NONE);

/** The evidence items of one statement (empty for an opening, an intervention or a debate with no evidence stage). */
export function useStatementEvidence(entryId: string) {
  return useContext(EvidenceContext).evidence.byEntry.get(entryId);
}

export function useEvidenceState(debate: DebateSession | null | undefined): EvidenceState {
  const { debate: full, state } = useCommunityDiagnostics((debate ?? null) as DebateSession | null);
  const evidence = useMemo(() => evidenceOfDebate(full), [full]);
  return useMemo(() => ({ evidence, loading: state === 'loading' }), [evidence, state]);
}
