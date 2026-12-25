// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §2): every source CITED anywhere in a debate, with the camps and the number of statements that cited it.
// Built from the same per-entry rules as the statement line (sourcesOfferedCited.ts), so the two cannot disagree.
// t/2384: (a) a statement with no evidence stage (a shared or community debate: diagnostics are stripped) still lists the sources it links as markdown;
// (b) each row carries the worst fact-check verdict among the cards on the statements that cite it.

import type { TranscriptEntry } from '@lib/debate/types';
import { storedCheckOf, uncheckedTagOf } from './factCheckView';
import { citedDocIds, offeredDocsOf, type DocMetaLike, type OfferedDoc } from './sourcesOfferedCited';

export interface DebateSource {
  doc: OfferedDoc;
  /** Speakers (camp keys) that cited it, in first-cited order. */
  camps: string[];
  statements: number;
  /** Ids of the statements that cite it. */
  entryIds: string[];
  /** The worst verdict among the fact-check cards on those statements; with no finished verdict, 'pending' (a check failed) or else 'none'. Null when no card covers them. */
  verdict: FactVerdictKey | null;
  /** How many cards the verdict summarises. */
  verdictCards: number;
  /** t/3421: set when no card behind that verdict searched the web or recorded a source (the card's own collapsed tag). */
  verdictTag?: ReturnType<typeof uncheckedTagOf>;
}

export interface DebateSources {
  cited: DebateSource[];
  /** Distinct documents offered to any debater (0 when no entry has an evidence stage: the 'of m offered' part is then not shown). */
  offeredTotal: number;
}

type FactVerdictKey = 'false' | 'disputed' | 'partially_accurate' | 'unverifiable' | 'supported' | 'pending' | 'none';

interface CardVerdict {
  verdict: FactVerdictKey;
  tag: ReturnType<typeof uncheckedTagOf>;
}

/** Worst first (docs/ux/debate-evidence-line.md §2). A pending card never hides a finished one. */
const WORST_FIRST: readonly FactVerdictKey[] = ['false', 'disputed', 'partially_accurate', 'unverifiable', 'supported'];

interface DebateLike {
  transcript: readonly TranscriptEntry[];
  doc_meta?: Record<string, DocMetaLike | string>;
  diagnostics?: { entries?: Record<string, { stage_diagnostics?: unknown } | undefined> };
  argument_network?: { nodes?: ReadonlyArray<{ id: string; source_entry_id?: string }> };
}

const MD_LINK = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;

/** The sources a statement links as markdown, one per URL: the only trace left when the debate has no evidence stage. A link's text is its title. */
export function linkedSourcesOf(content: string): OfferedDoc[] {
  const out = new Map<string, OfferedDoc>();
  for (const m of content.matchAll(MD_LINK)) {
    const url = m[2];
    if (!out.has(url)) out.set(url, { docId: url, title: m[1].trim(), titleSource: 'doc_meta', idLike: false, url, year: null });
  }
  return [...out.values()];
}

function cardVerdictOf(metadata: Record<string, unknown> | undefined): CardVerdict & { claimId?: string } {
  const check = storedCheckOf(metadata) as { verdict?: string; target_an_id?: string; web_search_grounding?: unknown } | undefined;
  const finished = (WORST_FIRST as readonly string[]).includes(check?.verdict ?? '');
  const unfinished = check?.verdict === 'pending' ? 'pending' : 'none';
  return {
    claimId: check?.target_an_id,
    verdict: finished ? (check!.verdict as FactVerdictKey) : unfinished,
    tag: uncheckedTagOf(metadata, check?.web_search_grounding),
  };
}

/** Statement id -> what each fact-check card whose target claim comes from it says. Read as the card reads it (t/3421): automatic and project-document checks count too. */
function verdictsByStatement(debate: DebateLike): Map<string, CardVerdict[]> {
  const statementOfClaim = new Map<string, string>();
  for (const n of debate.argument_network?.nodes ?? []) if (n.source_entry_id) statementOfClaim.set(n.id, n.source_entry_id);
  const out = new Map<string, CardVerdict[]>();
  for (const e of debate.transcript) {
    if (e.type !== 'fact-check') continue;
    const card = cardVerdictOf(e.metadata as Record<string, unknown> | undefined);
    const statement = card.claimId ? statementOfClaim.get(card.claimId) : undefined;
    if (statement) out.set(statement, [...(out.get(statement) ?? []), card]);
  }
  return out;
}

function worstOf(cards: readonly CardVerdict[]): FactVerdictKey | null {
  if (cards.length === 0) return null;
  const has = (v: FactVerdictKey) => cards.some(c => c.verdict === v);
  return WORST_FIRST.find(has) ?? (has('pending') ? 'pending' : 'none');
}

/** One card that did search, or scored from the project's documents, is enough for the verdict to stand unmarked. Design p/14#788: 'no web search' only when every card
 *  behind it is an unsearched automatic check; a mix of the two reads 'no web sources'. */
function tagOf(cards: readonly CardVerdict[], worst: FactVerdictKey | null): CardVerdict['tag'] {
  const behind = cards.filter(c => c.verdict === worst);
  if (behind.length === 0 || !behind.every(c => c.tag)) return undefined;
  return behind.every(c => c.tag === 'no web search') ? 'no web search' : 'no web sources';
}

type Rows = Map<string, DebateSource>;

function addCitation(rows: Rows, doc: OfferedDoc, entry: TranscriptEntry): void {
  const row = rows.get(doc.docId) ?? { doc, camps: [], statements: 0, entryIds: [], verdict: null, verdictCards: 0 };
  row.statements += 1;
  row.entryIds.push(entry.id);
  if (!row.camps.includes(entry.speaker)) row.camps.push(entry.speaker);
  rows.set(doc.docId, row);
}

/** One statement's citations: the offered documents it cites, or (no evidence stage) the sources it links as markdown. Returns the documents offered to it. */
function collectEntry(rows: Rows, debate: DebateLike, entry: TranscriptEntry): OfferedDoc[] {
  const stages = debate.diagnostics?.entries?.[entry.id]?.stage_diagnostics as Parameters<typeof offeredDocsOf>[0];
  const offered = offeredDocsOf(stages, debate.doc_meta);
  const content = entry.content ?? '';
  const cited = offered.length === 0 ? linkedSourcesOf(content) : offered.filter(d => citedDocIds(offered, content, stages).includes(d.docId));
  for (const doc of cited) addCitation(rows, doc, entry);
  return offered;
}

function attachVerdicts(rows: Rows, debate: DebateLike): void {
  const byStatement = verdictsByStatement(debate);
  for (const row of rows.values()) {
    const all = row.entryIds.flatMap(id => byStatement.get(id) ?? []);
    row.verdict = worstOf(all);
    row.verdictCards = all.length;
    row.verdictTag = tagOf(all, row.verdict);
  }
}

export function sourcesOfDebate(debate: DebateLike | null | undefined): DebateSources {
  const rows: Rows = new Map();
  const offeredIds = new Set<string>();
  if (!debate) return { cited: [], offeredTotal: 0 };
  for (const entry of debate.transcript ?? []) collectEntry(rows, debate, entry).forEach(d => offeredIds.add(d.docId));
  attachVerdicts(rows, debate);
  const cited = [...rows.values()].sort((a, b) => b.statements - a.statements || a.doc.title.localeCompare(b.doc.title));
  return { cited, offeredTotal: offeredIds.size };
}

/**
 * t/2334 (Design t/2334#5, Comp-Linguist t/2334#3): the documents cited by ONE set of statements (the statements where the camps state a dispute), each with the camps that
 * cited it in THOSE statements and the fact-check verdict of the cards on THOSE statements only (a verdict attaches to a citing statement, never to a crux).
 * Order is first citation in the transcript, not the number of citing statements: no order may imply weight.
 */
export function sourcesOfEntries(debate: DebateLike | null | undefined, entryIds: readonly string[]): DebateSource[] {
  if (!debate || entryIds.length === 0) return [];
  const wanted = new Set(entryIds);
  const rows: Rows = new Map();
  for (const entry of debate.transcript ?? []) if (wanted.has(entry.id)) collectEntry(rows, debate, entry);
  attachVerdicts(rows, debate);
  return [...rows.values()];
}
