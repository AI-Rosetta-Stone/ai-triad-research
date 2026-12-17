// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2526 (Design t/2526#2, t/2525 step A): what Report > Common ground says about each agreement point, worked out from the data in
// one place so the intro and the chips can never disagree. Pure functions; the components only draw the result.

import type { AgreementPointView } from '@lib/debate/synthesisView';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

const CAMP_NAMES: Record<string, string> = { accelerationist: 'Accelerationist', safetyist: 'Safetyist', skeptic: 'Skeptic' };

export const INTRO_ALL_THREE = 'Points all three camps accept.';
export const INTRO_MIXED = 'Points two or more camps accept. Each shows which camps.';

/** The camp's display name; an id outside the three is shown as stored. */
export function campName(id: string): string {
  return CAMP_NAMES[id.trim().toLowerCase()] ?? id;
}

/** How a point's camps are shown: `all` is the one neutral chip, `camps` is one chip per camp (one or two), `none` shows no chip. */
export type CampsShown = { kind: 'all' } | { kind: 'camps'; camps: string[] } | { kind: 'none' };

export function campsShown(point: Pick<AgreementPointView, 'povers'>): CampsShown {
  const camps = [...new Set(point.povers)];
  if (camps.length >= 3) return { kind: 'all' };
  return camps.length === 0 ? { kind: 'none' } : { kind: 'camps', camps };
}

/** The intro line for the section: the all-three wording only when every point has all three camps. No points, no intro. */
export function commonGroundIntro(points: readonly AgreementPointView[]): string | null {
  if (points.length === 0) return null;
  return points.every(p => campsShown(p).kind === 'all') ? INTRO_ALL_THREE : INTRO_MIXED;
}

/** `Conceded by Skeptic`, `Conceded by Safetyist and Skeptic`; null when nobody conceded. The engine ships one string (t/2528), so
 *  a list inside it ('a, b', 'a and b') is split into camps. */
export function concededLabel(concededBy: string | null): string | null {
  const names = (concededBy ?? '').split(/\s*(?:,|&|\band\b)\s*/i).map(s => s.trim()).filter(Boolean).map(campName);
  if (names.length === 0) return null;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `Conceded by ${list}`;
}

const warnedViews = new WeakSet<object>();

/** One WARN per debate (per points list) when a point names fewer than two camps, which the data should never do. */
export function warnFewCampsOnce(points: readonly AgreementPointView[]): void {
  if (warnedViews.has(points)) return;
  const few = points.filter(p => new Set(p.povers).size < 2).length;
  if (few === 0) return;
  warnedViews.add(points);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'debate-workspace', level: 'warn',
    message: `Common ground: ${few} of ${points.length} agreement points name fewer than two camps; showing the chip the data has, if any`,
    error: { name: 'CommonGroundCamps', message: 'agreement point with fewer than two camps', stack: '' },
  });
}
