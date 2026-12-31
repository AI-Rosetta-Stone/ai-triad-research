// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1972: the camp-dependent choices the panes make, as pure functions of a TopicContext so a test can swap the context
// (this app's tests run without a DOM, so the components themselves are not rendered).

import type { TopicContext } from '@lib/topic/browser';
import { campBgRef, campColorRef } from './campColors';

/** The short label of a pov in tight places: the camp's shortLabel, 'CC' for situations, else its first three letters. */
export function povLabel(topic: TopicContext, pov: string): string {
  const camp = topic.campByKey(pov);
  if (camp) return camp.shortLabel;
  if (pov === 'situations') return 'CC';
  return pov.slice(0, 3);
}

/** The povs shown expanded when the key points pane opens: every camp. */
export function initialExpandedPovs(topic: TopicContext): Set<string> {
  return new Set(topic.campKeys);
}

/** An empty bucket per camp, in declared order. */
export function emptyPovGroups<T>(topic: TopicContext): Record<string, T[]> {
  return Object.fromEntries(topic.campKeys.map(k => [k, [] as T[]]));
}

/** The order the unmapped concepts are grouped in: the camps, then the cross-cutting situations. */
export function unmappedPovOrder(topic: TopicContext): string[] {
  return [...topic.campKeys, 'situations'];
}

/** How a pov is shown in the panes: its label, plus the CSS variables its colour and tint come from. */
export interface PovView { label: string; colorVar: string; bgVar: string }

/**
 * How a pov is shown in the panes. A camp shows its own label and its colour tokens; the platform's
 * 'situations' group keeps the app's own situations look; anything else falls back to a muted label.
 */
export function povView(topic: TopicContext, pov: string): PovView {
  const camp = topic.campByKey(pov);
  if (camp) return { label: camp.label, colorVar: campColorRef(camp.prefix), bgVar: campBgRef(camp.prefix) };
  if (pov === 'situations') return { label: 'Situations', colorVar: 'var(--text-secondary)', bgVar: 'var(--bg-secondary)' };
  return { label: pov, colorVar: 'var(--text-secondary)', bgVar: '' };
}

/** The camp whose role is 'skeptic' — the DOLCE rewrite prompt's default pov. Undefined when the topic declares none. */
export function skepticRolePov(topic: TopicContext): string | undefined {
  return topic.camps.find((c) => c.role === 'skeptic')?.key;
}

/** The colour a source's pov tag shows in: the camp's colour token, or the muted fallback for anything else. */
export function povColorVar(topic: TopicContext, tag: string): string {
  const camp = topic.campByKey(tag);
  return camp ? campColorRef(camp.prefix) : 'var(--text-muted)';
}

/** t/3942: the pipeline marks an unmapped concept with no camp as suggested_pov "none"; consumers
 *  treat that value exactly as a missing camp (the empty string), never as a camp named "none". */
export function normalizeSuggestedPov(pov: string): string {
  return pov === 'none' ? '' : pov;
}
