// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §2): every source CITED anywhere in a debate, with the camps and the number of statements that cited it.
// Built from the same per-entry rules as the statement line (sourcesOfferedCited.ts), so the two cannot disagree.

import type { TranscriptEntry } from '@lib/debate/types';
import { citedDocIds, offeredDocsOf, type DocMetaLike, type OfferedDoc } from './sourcesOfferedCited';

export interface DebateSource {
  doc: OfferedDoc;
  /** Speakers (camp keys) that cited it, in first-cited order. */
  camps: string[];
  statements: number;
}

export interface DebateSources {
  cited: DebateSource[];
  /** Distinct documents offered to any debater (0 when no entry has an evidence stage: the 'of m offered' part is then not shown). */
  offeredTotal: number;
}

interface DebateLike {
  transcript: readonly TranscriptEntry[];
  doc_meta?: Record<string, DocMetaLike | string>;
  diagnostics?: { entries?: Record<string, { stage_diagnostics?: unknown } | undefined> };
}

export function sourcesOfDebate(debate: DebateLike | null | undefined): DebateSources {
  const bySource = new Map<string, DebateSource>();
  const offeredIds = new Set<string>();
  for (const entry of debate?.transcript ?? []) {
    const stages = debate?.diagnostics?.entries?.[entry.id]?.stage_diagnostics as Parameters<typeof offeredDocsOf>[0];
    const offered = offeredDocsOf(stages, debate?.doc_meta);
    offered.forEach(d => offeredIds.add(d.docId));
    for (const id of citedDocIds(offered, entry.content ?? '', stages)) {
      const doc = offered.find(d => d.docId === id);
      if (!doc) continue;
      const row = bySource.get(id) ?? { doc, camps: [], statements: 0 };
      row.statements += 1;
      if (!row.camps.includes(entry.speaker)) row.camps.push(entry.speaker);
      bySource.set(id, row);
    }
  }
  const cited = [...bySource.values()].sort((a, b) => b.statements - a.statements || a.doc.title.localeCompare(b.doc.title));
  return { cited, offeredTotal: offeredIds.size };
}
