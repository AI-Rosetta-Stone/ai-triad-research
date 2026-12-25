// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2526 (Design t/2526#2, t/2525 step A): what Report > Common ground says about each agreement point, worked out from the data in
// one place so the intro and the chips can never disagree. Pure functions; the components only draw the result.

import type { AgreementPointView } from '@lib/debate/synthesisView';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export const INTRO_ALL_THREE = 'Points all three camps accept.';
export const INTRO_MIXED = 'Points two or more camps accept. Each shows which camps.';

type Camps = readonly { key: string; label: string }[];

/** The camp's display name: the topic's label for the stored id, else the id with a capital. */
export function campName(id: string, camps: Camps): string {
  const t = id.trim();
  const camp = camps.find(c => c.key === t.toLowerCase());
  if (camp) return camp.label;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** How a point's camps are shown: `all` is the one neutral chip, `camps` is one chip per camp (one or two), `none` shows no chip. */
export type CampsShown = { kind: 'all' } | { kind: 'camps'; camps: string[] } | { kind: 'none' };

export function campsShown(point: Pick<AgreementPointView, 'povers'>, campCount: number): CampsShown {
  const camps = [...new Set(point.povers)];
  if (campCount > 1 && camps.length >= campCount) return { kind: 'all' };
  return camps.length === 0 ? { kind: 'none' } : { kind: 'camps', camps };
}

/** The chip for a point every camp shares. */
export const allCampsChip = (campCount: number): string => (campCount === 3 ? 'All three camps' : campCount === 2 ? 'Both camps' : `All ${campCount} camps`);

/** The intro line for the section: the every-camp wording only when every point has all the topic's camps. No points, no intro. */
export function commonGroundIntro(points: readonly AgreementPointView[], campCount: number): string | null {
  if (points.length === 0) return null;
  if (!points.every(p => campsShown(p, campCount).kind === 'all')) return INTRO_MIXED;
  return campCount === 3 ? INTRO_ALL_THREE : campCount === 2 ? 'Points both camps accept.' : `Points all ${campCount} camps accept.`;
}

/** `Conceded by Skeptic`, `Conceded by Safetyist and Skeptic`; null when nobody conceded. The engine ships one string (t/2528), so
 *  a list inside it ('a, b', 'a and b') is split into camps. */
export function concededLabel(concededBy: string | null, camps: Camps): string | null {
  const names = (concededBy ?? '').split(/\s*(?:,|&|\band\b)\s*/i).map(s => s.trim()).filter(Boolean).map(n => campName(n, camps));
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
