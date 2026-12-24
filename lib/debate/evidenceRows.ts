// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3263: the one rule that says which facts and key points of an evidence stage count as evidence rows. Pure, no imports, so the renderer
// (debate-workspace/evidenceOfDebate.ts) and the server both use it.

export interface EvidenceRow {
  kind: 'fact' | 'keyPoint';
  /** The fact `claim` or the key point `point`, whole. */
  text: string;
  raw: Record<string, unknown>;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

/** Facts with a non-blank `claim`, then key points with a non-blank `point`. A missing or malformed work product gives none. */
export function evidenceRowsOf(workProduct: unknown): EvidenceRow[] {
  if (!workProduct || typeof workProduct !== 'object') return [];
  const wp = workProduct as Record<string, unknown>;
  const rows: EvidenceRow[] = [];
  for (const raw of list(wp.facts)) { const text = str(raw.claim); if (text) rows.push({ kind: 'fact', text, raw }); }
  for (const raw of list(wp.keyPoints)) { const text = str(raw.point); if (text) rows.push({ kind: 'keyPoint', text, raw }); }
  return rows;
}
