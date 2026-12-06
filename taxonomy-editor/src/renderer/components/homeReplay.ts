// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1382 (t/1178 Home): the Home specimen link opens a randomly picked community debate, not one fixed id (t/1192 hardwired
// 953c4d1e, which vanished from the PI's data and broke the link). Candidates come from the community list fields only (no
// full-debate fetch): closed, at least 10 turns, and all three camps spoke. The pick is kept for the session so the link
// does not change under the reader. `from=home` is the flag that makes the 'You are viewing an example' bar show, for
// whichever debate was opened from Home; a reader who opens a debate from the community library does not see it.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DebateCamp } from '../../../../lib/debate/debateCamps';

/** The list fields the picker reads. Both the community list (CommunityDebate) and the desktop's local list (DebateSessionSummary) carry them. */
export interface HomeReplayRow {
  id: string;
  phase?: string;
  turn_count?: number;
  camps?: DebateCamp[];
}

/** Where the candidates come from (t/1382, TL p/157#62): the web build lists community debates and opens them with community=1; the
 *  desktop build lists the debates saved on this machine and opens them as the reader's own (no community=1). */
export interface HomeReplaySource {
  kind: 'community' | 'local';
  list: () => Promise<unknown[]>;
}


export const HOME_REPLAY_MIN_TURNS = 10;
export const HOME_REPLAY_SESSION_KEY = 'aitriad.homeReplay.id.v1';

const ALL_CAMPS = ['acc', 'saf', 'skp'] as const;

/** The list fields a Home candidate must have: closed, enough turns, all three camps. A row missing a field is not a candidate. */
export function isHomeReplayCandidate(d: HomeReplayRow): boolean {
  if (!d || typeof d.id !== 'string' || d.id === '') return false;
  if (d.phase !== 'closed') return false;
  if (typeof d.turn_count !== 'number' || d.turn_count < HOME_REPLAY_MIN_TURNS) return false;
  const camps = d.camps ?? [];
  return ALL_CAMPS.every(c => camps.includes(c));
}

export function homeReplayCandidates(debates: readonly HomeReplayRow[]): HomeReplayRow[] {
  return debates.filter(isHomeReplayCandidate);
}

/** One candidate at random, or null when there is none. `random` is injectable for tests. */
export function pickHomeReplay(debates: readonly HomeReplayRow[], random: () => number = Math.random): HomeReplayRow | null {
  const candidates = homeReplayCandidates(debates);
  if (candidates.length === 0) return null;
  return candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))];
}

export function homeReplayPath(debateId: string, kind: HomeReplaySource['kind'] = 'community'): string {
  return `/debate/${encodeURIComponent(debateId)}?${kind === 'community' ? 'community=1&' : ''}from=home`;
}

/** The one picker for both sources: list, filter, pick. `listed` is the list size, for the WARN reason. A failed list throws (the caller logs it). */
export async function pickFromSource(source: HomeReplaySource, random: () => number = Math.random): Promise<{ picked: HomeReplayRow | null; listed: number }> {
  const rows = await source.list();
  const list = Array.isArray(rows) ? (rows as HomeReplayRow[]) : [];
  return { picked: pickHomeReplay(list, random), listed: list.length };
}

/** The id picked earlier in this session, or null (none yet, or sessionStorage unavailable: the caller then picks again). */
export function readHomeReplayId(): string | null {
  try {
    const v = sessionStorage.getItem(HOME_REPLAY_SESSION_KEY);
    return v ? v : null;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'home-replay', level: 'warn', message: 'sessionStorage unreadable; the Home example debate is picked again (WARN: fallback)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return null;
  }
}

export function writeHomeReplayId(id: string): void {
  try {
    sessionStorage.setItem(HOME_REPLAY_SESSION_KEY, id);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'home-replay', level: 'warn', message: 'sessionStorage unwritable; the Home example debate may change on the next render (WARN: fallback)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

// The in-app click: navigation rewrites the URL to the debate's own path (no ?from=home), so the click is also remembered here.
let clickedFromHome = false;
export function markOpenedFromHome(): void { clickedFromHome = true; }
export function clearOpenedFromHome(): void { clickedFromHome = false; }

/** True when the reader came from the Home replay link: this tab's click on it, or a URL that carries ?from=home (a new tab, a pasted link). */
export function openedFromHome(search: string): boolean {
  return clickedFromHome || new URLSearchParams(search).get('from') === 'home';
}
