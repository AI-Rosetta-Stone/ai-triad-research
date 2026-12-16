// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The evidence base of a debate, for synthesis (t/2332, t/2328 D, Comp-Linguist p/183#223): the sources the debaters CITED and the fact-check
 * verdicts, in a small bounded list the synthesis prompt may name, so a crux typed resolvable_by_evidence can point at a real cited source
 * or verdict instead of inventing one.
 *
 * Pure and deterministic: the same entries always give the same list (shared sources first, then the more-cited, then first-cited order;
 * verdicts in stored order). No model call. The data is already stored: a statement's cited documents are in its
 * `evidence` stage diagnostics (`evidence_utilization.cited_docs`, written by the turn pipeline), a fact-check is a transcript entry with
 * `metadata.fact_check`. Without the diagnostics (a debate saved with diagnostics off) there are no cited sources, and the base is then
 * only the verdicts, or empty (the prompt is then unchanged).
 *
 * "Cited by" means a debater used the source; it is NOT that the camp endorses it or that it settles anything. The block says so.
 */

import type { TranscriptEntry } from './types/session.js';
import type { DebateDiagnostics } from './types/diagnostics.js';

/** How many sources and verdicts the block lists at most. STIPULATED start (Comp-Linguist p/183#223); the caps are measured, not derived. */
export const SYNTHESIS_EVIDENCE_CAPS = { sources: 8, verdicts: 6 } as const;
export interface SynthesisEvidenceCaps { sources: number; verdicts: number }

export interface EvidenceSource {
  doc_id: string;
  title: string;
  /** The year read from the document id when it ends in one (`...-2024`); absent otherwise. */
  year?: string;
  /** The camps whose statements cited it, in first-citing order. */
  camps: string[];
  /** How many statements cited it. */
  statements: number;
}
export interface EvidenceVerdict { verdict: string; finding: string }
export interface SynthesisEvidenceBase {
  /** At most `caps.sources`: the ones cited by 2+ camps first. */
  sources: EvidenceSource[];
  /** At most `caps.verdicts`. */
  verdicts: EvidenceVerdict[];
  /** How many sources and verdicts there were before the caps cut the list (for the diagnostics). */
  total: { sources: number; verdicts: number };
}

type DocTitles = Record<string, string | { title?: string }>;
const STATEMENT_TYPES = new Set(['statement', 'cross-respond', 'rebuttal', 'opening', 'concluding']);

/** The documents a statement cited, from its evidence-stage diagnostics. */
function citedDocsOf(entryId: string, diagnostics: DebateDiagnostics | undefined): { doc_id: string; title?: string }[] {
  const stages = diagnostics?.entries?.[entryId]?.stage_diagnostics;
  const wp = stages?.find((s) => s.stage === 'evidence')?.work_product as { evidence_utilization?: { cited_docs?: { doc_id?: string; title?: string }[] } } | undefined;
  const cited = wp?.evidence_utilization?.cited_docs;
  return Array.isArray(cited) ? cited.filter((c): c is { doc_id: string; title?: string } => typeof c?.doc_id === 'string' && c.doc_id.length > 0) : [];
}

function titleOf(docId: string, fromDiag: string | undefined, docTitles: DocTitles | undefined): string {
  const meta = docTitles?.[docId];
  const fromMeta = typeof meta === 'string' ? meta : meta?.title;
  return (fromDiag || fromMeta || docId).replace(/\s+/g, ' ').trim().slice(0, 160);
}

function collectSources(entries: readonly TranscriptEntry[], diagnostics: DebateDiagnostics | undefined, docTitles: DocTitles | undefined): EvidenceSource[] {
  const byDoc = new Map<string, EvidenceSource>();
  for (const e of entries) {
    if (!STATEMENT_TYPES.has(e.type) || e.speaker === 'system' || e.speaker === 'moderator') continue;
    const seenInEntry = new Set<string>();
    for (const c of citedDocsOf(e.id, diagnostics)) {
      if (seenInEntry.has(c.doc_id)) continue;
      seenInEntry.add(c.doc_id);
      const s = byDoc.get(c.doc_id) ?? { doc_id: c.doc_id, title: titleOf(c.doc_id, c.title, docTitles), camps: [], statements: 0, ...(/-(\d{4})$/.test(c.doc_id) ? { year: /-(\d{4})$/.exec(c.doc_id)![1] } : {}) };
      if (!s.camps.includes(String(e.speaker))) s.camps.push(String(e.speaker));
      s.statements++;
      byDoc.set(c.doc_id, s);
    }
  }
  return [...byDoc.values()];
}

function collectVerdicts(entries: readonly TranscriptEntry[]): EvidenceVerdict[] {
  const out: EvidenceVerdict[] = [];
  for (const e of entries) {
    if (e.type !== 'fact-check') continue;
    const fc = (e.metadata as { fact_check?: { verdict?: unknown; finding?: unknown; explanation?: unknown } } | undefined)?.fact_check;
    if (!fc || typeof fc.verdict !== 'string' || fc.verdict.length === 0) continue;
    const text = typeof fc.finding === 'string' && fc.finding ? fc.finding : typeof fc.explanation === 'string' ? fc.explanation : '';
    out.push({ verdict: fc.verdict, finding: text.replace(/\s+/g, ' ').trim().slice(0, 240) });
  }
  return out;
}

/** The evidence base of a debate, bounded by `caps`; deterministic. */
export function buildSynthesisEvidenceBase(
  entries: readonly TranscriptEntry[],
  diagnostics?: DebateDiagnostics,
  docTitles?: DocTitles,
  caps: SynthesisEvidenceCaps = SYNTHESIS_EVIDENCE_CAPS,
): SynthesisEvidenceBase {
  const sources = collectSources(entries, diagnostics, docTitles).map((s, i) => ({ s, i }));
  sources.sort((a, b) => Number(b.s.camps.length >= 2) - Number(a.s.camps.length >= 2) || b.s.statements - a.s.statements || a.i - b.i);
  const verdicts = collectVerdicts(entries);
  return {
    sources: sources.slice(0, Math.max(0, caps.sources)).map((x) => x.s),
    verdicts: verdicts.slice(0, Math.max(0, caps.verdicts)),
    total: { sources: sources.length, verdicts: verdicts.length },
  };
}

/** True when there is nothing to list. */
export function isEmptyEvidenceBase(base: SynthesisEvidenceBase | undefined): boolean {
  return !base || (base.sources.length === 0 && base.verdicts.length === 0);
}

/**
 * The prompt block ('' when empty). The rule at its end is the point of the block: name a listed source or verdict where it bears on a disagreement
 * or crux, never one that is not listed.
 */
export function formatSynthesisEvidenceBlock(base: SynthesisEvidenceBase | undefined): string {
  if (!base || isEmptyEvidenceBase(base)) return '';
  const lines: string[] = ['=== EVIDENCE CITED IN THE DEBATE ==='];
  if (base.sources.length > 0) {
    lines.push('Sources the debaters cited ("cited by" means a debater used the source; it does not mean that camp endorses it or that it settles the point):');
    for (const s of base.sources) {
      const shared = s.camps.length >= 2 ? ' (cited by more than one camp)' : '';
      lines.push(`- "${s.title}"${s.year ? ` (${s.year})` : ''}: cited by ${s.camps.join(', ')}${shared}`);
    }
  }
  if (base.verdicts.length > 0) {
    lines.push('Fact-check verdicts on statements in this debate:');
    for (const v of base.verdicts) lines.push(`- ${v.verdict}${v.finding ? `: ${v.finding}` : ''}`);
  }
  lines.push('Where one of these sources or verdicts bears on a disagreement or a crux, name it by its title or verdict in that item. Name NO source or verdict that is not listed here. If none bears on it, say what kind of evidence would settle it.');
  return lines.join('\n');
}
