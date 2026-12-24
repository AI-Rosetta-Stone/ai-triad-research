// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3167 (t/3168 spec): every evidence item collected for each statement (the evidence stage's facts, then key points), from the saved diagnostics.
// One pure module: the outline's `Evidence (n)`, the page's rows and each statement's link all read it, so their counts cannot disagree.
// Titles come from offeredDocsOf (sourcesOfferedCited.ts). Old debates and copies with missing fields give fewer or no items, never an error.

import { offeredDocsOf, type DocMetaLike, type OfferedDoc } from './sourcesOfferedCited';

export type EvidenceKind = 'fact' | 'keyPoint';

export interface EvidenceItem {
  entryId: string;
  /** The statement's speaker, as the transcript has it. */
  speaker: string;
  kind: EvidenceKind;
  /** The fact `claim` or the key point `point`, whole. */
  text: string;
  /** Fact `specificity` or key point `stance`, as stored (may be absent or unknown: the caller words it). */
  quality: string | null;
  /** Key points only: the camp the stance is about. */
  pov: string | null;
  /** Facts only: `doc_position`, as stored. */
  docPosition: string | null;
  /** The document, or null when the item names none. */
  doc: OfferedDoc | null;
}

export interface EvidenceOfDebate {
  /** In statement order; within a statement facts then key points, as collected. */
  items: EvidenceItem[];
  byEntry: Map<string, EvidenceItem[]>;
  total: number;
}

interface EntryLike { id: string; speaker: string }
interface DebateLike {
  transcript?: readonly EntryLike[];
  doc_meta?: Record<string, DocMetaLike | string>;
  diagnostics?: { entries?: Record<string, { stage_diagnostics?: unknown } | undefined> };
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

type Docs = Map<string, OfferedDoc>;
const docOf = (docs: Docs, id: unknown): OfferedDoc | null => docs.get(str(id) ?? '') ?? null;

function itemsOfEntry(entry: EntryLike, stages: unknown[], docMeta: DebateLike['doc_meta']): EvidenceItem[] {
  const wp = (stages as Array<{ stage?: string; work_product?: Record<string, unknown> | null }>).find(s => s?.stage === 'evidence')?.work_product;
  if (!wp) return [];
  const docs: Docs = new Map(offeredDocsOf(stages as Parameters<typeof offeredDocsOf>[0], docMeta).map(d => [d.docId, d]));
  const base = { entryId: entry.id, speaker: entry.speaker };
  const facts = list(wp.facts).flatMap((f): EvidenceItem[] => {
    const text = str(f.claim);
    return text ? [{ ...base, kind: 'fact', text, quality: str(f.specificity), pov: null, docPosition: str(f.doc_position), doc: docOf(docs, f.doc_id) }] : [];
  });
  const keyPoints = list(wp.keyPoints).flatMap((k): EvidenceItem[] => {
    const text = str(k.point);
    return text ? [{ ...base, kind: 'keyPoint', text, quality: str(k.stance), pov: str(k.pov), docPosition: null, doc: docOf(docs, k.doc_id) }] : [];
  });
  return [...facts, ...keyPoints];
}

export function evidenceOfDebate(debate: DebateLike | null | undefined): EvidenceOfDebate {
  const items: EvidenceItem[] = [];
  const byEntry = new Map<string, EvidenceItem[]>();
  for (const entry of debate?.transcript ?? []) {
    const stages = debate?.diagnostics?.entries?.[entry.id]?.stage_diagnostics;
    const own = Array.isArray(stages) ? itemsOfEntry(entry, stages, debate?.doc_meta) : [];
    if (own.length === 0) continue;
    items.push(...own);
    byEntry.set(entry.id, own);
  }
  return { items, byEntry, total: items.length };
}
