// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The entry detail the Diagnostics window shows for a transcript row, as a component any host can render (t/1849,
 * part of t/1848). This module is small and eager (types, the Engine-tab list, the crumb label, a lazy wrapper);
 * the detail itself (EntryDetailHost, with the whole tab graph) loads on first mount.
 */

import React from 'react';
import type { DebateSession } from '../../types/debate';
import { roleSpeakerLabel } from './speakerRoleLabel';
import type { EntryTab } from './window/types';

export interface EntryDetailHostProps {
  debate: DebateSession;
  /** The transcript entry to show. An id that is not in the debate shows one line, never a crash. */
  entryId: string;
  host: 'workspace' | 'window';
  /** True on the website: the Engine-class tabs are left out and one line says they are in the desktop app. */
  hosted: boolean;
  /** Prev/Next in the header; the host maps it to its route. Absent: Prev/Next do nothing. */
  onSelectEntry?: (entryId: string) => void;
  /** Deep link (?tab=). An unknown or hidden tab falls back to 'details'. */
  initialTab?: EntryTab;
  /** Called when the reader picks a tab, so the host can keep it in the URL (replace, not push). */
  onTabChange?: (tab: EntryTab) => void;
}

/** The entry tabs built from stage diagnostics, moderator trace or the extraction guard: prompts and stage output. */
export const HOSTED_ENTRY_ENGINE_TABS: readonly EntryTab[] = ['moderator', 'brief', 'plan', 'draft', 'lookahead', 'cite', 'exclusion', 'affect'];
export const ENTRY_TABS: readonly EntryTab[] = ['moderator', 'details', 'brief', 'plan', 'evidence', 'citations', 'draft', 'lookahead', 'cite', 'claims', 'exclusion', 'affect', 'tax-refs'];
export const ENGINE_DETAILS_NOTE = 'Engine details are in the desktop app.';

export function isEntryTab(v: unknown): v is EntryTab {
  return typeof v === 'string' && (ENTRY_TABS as readonly string[]).includes(v);
}

const SPEAKER_LABEL: Record<string, string> = { accelerationist: 'Accelerationist', safetyist: 'Safetyist', skeptic: 'Skeptic', user: 'You' };

/** The crumb for an entry: 'S3 · Accelerationist' (the window's statement number and the speaker). null for an unknown id. */
export function entryLabel(debate: Pick<DebateSession, 'transcript'>, entryId: string): string | null {
  const i = debate.transcript.findIndex(e => e.id === entryId);
  if (i < 0) return null;
  const { speaker: sp, type } = debate.transcript[i];
  return `S${i + 1} · ${roleSpeakerLabel(sp, type) ?? SPEAKER_LABEL[sp] ?? (sp ? sp[0].toUpperCase() + sp.slice(1) : 'Unknown')}`;
}

/** One dynamic import for the heavy module; a failed import is forgotten so a remount retries (as the registry does). */
let hostModule: Promise<typeof import('./EntryDetailHost')> | null = null;
function loadHost(): Promise<typeof import('./EntryDetailHost')> {
  hostModule ??= import('./EntryDetailHost').catch((err: unknown) => { hostModule = null; throw err; });
  return hostModule;
}

/** The entry detail for a host. The React.lazy is made per mount so a Retry that remounts reloads a failed chunk. */
export function EntryDetail(props: EntryDetailHostProps) {
  const Lazy = React.useMemo(() => React.lazy(async () => ({ default: (await loadHost()).EntryDetailHost })), []);
  return <React.Suspense fallback={<p className="ovr-italic-muted">Loading entry…</p>}><Lazy {...props} /></React.Suspense>;
}
