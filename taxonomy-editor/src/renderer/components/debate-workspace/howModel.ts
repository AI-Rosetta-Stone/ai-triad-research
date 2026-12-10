// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: the list under the How (details) view: 'Theory and Mechanisms' first, then the Diagnostics registry's sections for this debate in registry order,
// under a heading per group (Debate / Evidence / Engine). Pure; the registry decides which sections exist (and, on the web build, which groups are public).

import type { DebateSession } from '@lib/debate/types';
import { DIAGNOSTICS_SECTIONS, visibleDiagnosticsSections, type DiagnosticsGroup } from '../debate-diagnostics/diagnosticsRegistry';

export const THEORY_ID = 'theory';
export const THEORY_LABEL = 'Theory and Mechanisms';

export type HowEntry =
  | { kind: 'heading'; key: string; label: string }
  | { kind: 'item'; key: string; id: string; label: string; crumb: string; group: DiagnosticsGroup | null };

const GROUP_LABEL: Record<DiagnosticsGroup, string> = { debate: 'Debate', evidence: 'Evidence', engine: 'Engine' };

export function howEntries(debate: DebateSession, hosted: boolean): HowEntry[] {
  const entries: HowEntry[] = [{ kind: 'item', key: THEORY_ID, id: THEORY_ID, label: THEORY_LABEL, crumb: THEORY_LABEL, group: null }];
  const visible = visibleDiagnosticsSections(debate, { hosted });
  for (const group of ['debate', 'evidence', 'engine'] as const) {
    const inGroup = visible.filter(v => v.def.group === group);
    if (inGroup.length === 0) continue;
    entries.push({ kind: 'heading', key: `group-${group}`, label: GROUP_LABEL[group] });
    for (const v of inGroup) {
      entries.push({ kind: 'item', key: v.def.id, id: v.def.id, label: v.badge ? `${v.label} ${v.badge}` : v.label, crumb: v.def.label, group });
    }
  }
  return entries;
}

/** The item shown: the requested one when the list has it, else the theory page. */
export function resolveHow(requested: string | null, entries: readonly HowEntry[]): string {
  return requested && entries.some(e => e.kind === 'item' && e.id === requested) ? requested : THEORY_ID;
}

/** Every registry id, for tests that pin the page's anchors to the registry. */
export const REGISTRY_IDS: readonly string[] = DIAGNOSTICS_SECTIONS.map(s => s.id);
