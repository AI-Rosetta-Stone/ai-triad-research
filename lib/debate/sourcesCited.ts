// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Which source documents a statement's debater was OFFERED and which the statement CITES, and the debate-wide list of cited sources (t/3773).
// The offered/cited rules came from taxonomy-editor's sourcesOfferedCited.ts (t/2333, docs/ux/debate-evidence-line.md), so the panel and the
// exports can agree.
//   offered: the evidence stage's work_product (facts, keyPoints), per DOCUMENT (never per fact).
//   title:   session.doc_meta, else the quoted attribution line in the evidence stage's raw_response, else the document id (what the model saw).
//   cited:   the engine's own verdict (work_product.evidence_utilization.cited_docs) when the entry has it, else the document's title in the statement text.
// Nothing is invented: a link, author or date appears only when the debate stores it.

export interface DocMetaLike { title?: string; resolved_url?: string | null }

export type TitleSource = 'doc_meta' | 'evidence_block' | 'id';

export interface OfferedDoc {
  docId: string;
  title: string;
  titleSource: TitleSource;
  /** A title that is only the document id in other clothes (the model was given the id): shown with 'title not recorded', never linked in running text. */
  idLike: boolean;
  url: string | null;
  /** The year the evidence block gave for the document ('(2025)' or '(2025-12)' on a fact's attribution line); null for key points or when absent. Never invented. */
  year: string | null;
}

export interface StageLike { stage?: string; raw_response?: string; work_product?: Record<string, unknown> | null }

const normalise = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The title is the id again: equal to it after normalising, or a short humanised id with a long number in it ('ssrn 5288815' for 'ssrn-5288815-2025', the year dropped).
 *  A prefix test alone is wrong: 'Frontier AI Auditing' is a prefix of its own slug 'frontier-ai-auditing-2025' and is a real title. */
export function isIdLikeTitle(title: string, docId: string): boolean {
  const t = normalise(title);
  const i = normalise(docId);
  if (!t) return true;
  if (t === i) return true;
  const words = t.split(' ');
  return words.length <= 3 && words.some(w => /^\d{4,}$/.test(w)) && i.startsWith(t);
}

/** The quoted titles of the attribution lines (`      — "Title" (...)`) in the evidence block, in order: facts first, then key points, one line per item. */
export function attributionTitles(rawResponse: string | undefined): string[] {
  return attributions(rawResponse).map(a => a.title);
}

/** Each attribution line's title and, when the line gives one right after the title (`(2025)` or `(2025-12)`), its year. Facts carry it; key points do not. */
function attributions(rawResponse: string | undefined): Array<{ title: string; year: string | null }> {
  if (!rawResponse) return [];
  const out: Array<{ title: string; year: string | null }> = [];
  for (const line of rawResponse.split('\n')) {
    const m = /^\s+— "(.+)"(?: \((\d{4})(?:-\d{2})?\))?/.exec(line);
    if (m) out.push({ title: m[1], year: m[2] ?? null });
  }
  return out;
}

function docIdsOf(wp: Record<string, unknown>): string[] {
  const items = [...((wp.facts as Array<{ doc_id?: string }> | undefined) ?? []), ...((wp.keyPoints as Array<{ doc_id?: string }> | undefined) ?? [])];
  return items.map(i => i?.doc_id ?? '');
}

/** The documents this entry's debater was offered, one per document, in first-offered order. Empty when the entry has no evidence stage. */
export function offeredDocsOf(stageDiagnostics: readonly StageLike[] | undefined, docMeta: Readonly<Record<string, DocMetaLike | string>> | undefined): OfferedDoc[] {
  const stage = stageDiagnostics?.find(s => s.stage === 'evidence');
  const wp = stage?.work_product;
  if (!wp) return [];
  const ids = docIdsOf(wp);
  const block = attributions(stage?.raw_response);
  const blockTitles = block.map(b => b.title);
  // The block lists one attribution per item; when the counts differ the order cannot be trusted, so no block title is used.
  const blockUsable = blockTitles.length === ids.length;
  const out = new Map<string, OfferedDoc>();
  ids.forEach((docId, index) => {
    if (!docId || out.has(docId)) return;
    const entry = docMeta?.[docId];
    const meta: DocMetaLike | undefined = typeof entry === 'string' ? { title: entry } : entry;
    const url = meta?.resolved_url && /^https?:\/\//i.test(meta.resolved_url) ? meta.resolved_url : null;
    if (meta?.title) {
      out.set(docId, { docId, title: meta.title, titleSource: 'doc_meta', idLike: isIdLikeTitle(meta.title, docId), url, year: blockUsable ? block[index].year : null });
      return;
    }
    const fromBlock = blockUsable ? blockTitles[index] : undefined;
    if (fromBlock) {
      out.set(docId, { docId, title: fromBlock, titleSource: 'evidence_block', idLike: isIdLikeTitle(fromBlock, docId), url, year: block[index].year });
      return;
    }
    out.set(docId, { docId, title: docId, titleSource: 'id', idLike: true, url, year: null });
  });
  return [...out.values()];
}

/** Markdown links reduced to their text, so a link target is never matched as prose. */
const stripLinks = (text: string): string => text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const WORD = '[\\p{L}\\p{N}]';

/** A title appears in the text: case-insensitive, whole-word (no letter or digit touching either end). Titles under 5 characters never match. */
const formInText = (form: string, text: string): boolean => {
  if (form.trim().length < 5) return false;
  const re = new RegExp(`(?<!${WORD})${escapeRe(form.trim())}(?!${WORD})`, 'iu');
  return re.test(stripLinks(text));
};

const isBare = (t: string): boolean => t.split(/\s+/).length >= 2 || t.length >= 12;

/** The ways a debater writes a title: the full one, and the main title before a subtitle colon ('Frontier AI Auditing: Toward Rigorous ...' is cited as
 *  'Frontier AI Auditing'). The main title counts only when it would itself be linkable bare (two words or 12 characters), so 'Safety: A Primer' never makes 'Safety' a match. */
export function titleForms(title: string): string[] {
  const full = title.trim();
  const main = (full.split(/\s*[:：]\s+/)[0] ?? full).trim();
  return main !== full && main.length >= 5 && isBare(main) ? [full, main] : [full];
}

export function titleInText(title: string, text: string): boolean {
  return titleForms(title).some(form => formInText(form, text));
}

/** The form of `title` a running-text link may attach to in `text`, or null. Not id-like (the caller checks); two or more words or 12+ characters bare;
 *  a shorter or one-word title only inside quotes (Design, 2b). */
export function linkableForm(title: string, text: string): string | null {
  for (const form of titleForms(title)) {
    if (form.length < 5) continue;
    if (isBare(form) ? formInText(form, text) : new RegExp(`(["'‘“])${escapeRe(form)}(["'’”])`, 'iu').test(stripLinks(text))) return form;
  }
  return null;
}

export function linkableInText(title: string, text: string): boolean {
  return linkableForm(title, text) !== null;
}

interface UtilizationLike { cited_docs?: Array<{ doc_id?: string }> }

/** The ids of the offered documents the statement cites: the engine's own record (when the entry has one) UNION a title in the text. The record is a floor, not the
 *  answer: it matches only the full title or a four-word start, so a statement that names a paper by its main title ('Frontier AI Auditing' for 'Frontier AI
 *  Auditing: Toward ...') is recorded as citing nothing (debate 220842bf), which the text plainly contradicts. */
export function citedDocIds(offered: readonly OfferedDoc[], statement: string, stageDiagnostics?: readonly StageLike[]): string[] {
  const util = stageDiagnostics?.find(s => s.stage === 'evidence')?.work_product?.evidence_utilization as UtilizationLike | undefined;
  const recorded = new Set(Array.isArray(util?.cited_docs) ? util.cited_docs.map(c => c.doc_id).filter((x): x is string => !!x) : []);
  return offered.filter(d => recorded.has(d.docId) || titleInText(d.title, statement)).map(d => d.docId);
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

export interface CitedSource {
  docId: string;
  /** Null when only the document id is known: the title was not recorded. */
  title: string | null;
  authors: string[];
  date: string | null;
  url: string | null;
}

interface SessionLike {
  transcript?: ReadonlyArray<{ id: string; content?: string }>;
  doc_meta?: Readonly<Record<string, (DocMetaLike & { authors?: string[]; date_published?: string }) | string>>;
  diagnostics?: unknown;
}

type StagesById = Record<string, { stage_diagnostics?: StageLike[] } | undefined>;

function citedByEntry(session: SessionLike, entry: { id: string; content?: string }): OfferedDoc[] {
  const stages = (session.diagnostics as { entries?: StagesById } | undefined)?.entries?.[entry.id]?.stage_diagnostics;
  const offered = offeredDocsOf(stages, session.doc_meta);
  const content = entry.content ?? '';
  if (offered.length === 0) return linkedSourcesOf(content);
  const cited = new Set(citedDocIds(offered, content, stages));
  return offered.filter(d => cited.has(d.docId));
}

function citedSource(doc: OfferedDoc, docMeta: SessionLike['doc_meta']): CitedSource {
  const entry = docMeta?.[doc.docId];
  const meta = typeof entry === 'string' ? undefined : entry;
  return {
    docId: doc.docId,
    title: doc.idLike ? null : doc.title,
    authors: (meta?.authors ?? []).filter(Boolean),
    date: meta?.date_published || doc.year,
    url: doc.url,
  };
}

/** Every source a statement of the debate cites, once each, in the order first cited (no order may imply weight). */
export function citedSourcesOfDebate(session: SessionLike): CitedSource[] {
  const out = new Map<string, CitedSource>();
  for (const entry of session.transcript ?? []) {
    for (const doc of citedByEntry(session, entry)) if (!out.has(doc.docId)) out.set(doc.docId, citedSource(doc, session.doc_meta));
  }
  return [...out.values()];
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** One Markdown/text list line per cited source; only what the debate stores. */
export function citedSourceLines(session: SessionLike): string[] {
  return citedSourcesOfDebate(session).map(s => {
    const name = s.title ? oneLine(s.title) : `${s.docId} (title not recorded)`;
    const facts = [s.authors.map(oneLine).join(', '), s.date ?? '', s.url ?? ''].filter(Boolean);
    return ['- ' + name, ...facts].join(' | ');
  });
}
