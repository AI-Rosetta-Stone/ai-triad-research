// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md): which source documents a statement's debater was OFFERED and which the statement CITES, from the data the
// saved debate carries. One pure module, so the statement line, the Sources panel and the in-text title links cannot disagree.
//   offered: the evidence stage's work_product (facts, keyPoints), per DOCUMENT (never per fact).
//   title:   session.doc_meta, else the quoted attribution line in the evidence stage's raw_response, else the document id (what the model saw).
//   cited:   the engine's own verdict (work_product.evidence_utilization.cited_docs) when the entry has it, else the document's title in the statement text.

import { getGlobalRecorder } from '@lib/flight-recorder/index';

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

interface StageLike { stage?: string; raw_response?: string; work_product?: Record<string, unknown> | null }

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

export interface SourcesCount { offered: number; cited: number }

export function countsOf(offered: readonly OfferedDoc[], citedIds: readonly string[]): SourcesCount {
  return { offered: offered.length, cited: citedIds.length };
}

/** `Sources: 5 offered, 2 cited` (none cited: `Sources: 5 offered, none cited`). Null when nothing was offered: no line, no '0 offered'. */
export function sourcesLineText({ offered, cited }: SourcesCount): string | null {
  if (offered === 0) return null;
  return `Sources: ${offered} offered, ${cited === 0 ? 'none' : cited} cited`;
}

// ── In-text title links (docs/ux/debate-evidence-line.md §2b) ──────────────────────────────────────────────

const SOURCE_HREF = '#source-doc/';

/** The href a linked title carries: the document id and URL travel in it, so the link renderer needs no other lookup. */
export function sourceHref(doc: Pick<OfferedDoc, 'docId' | 'url' | 'title'>, label: string): string {
  // The full title travels too: the link's own children can be wrapped by other marks (a glossary term), so they are not a reliable title.
  // encodeURIComponent leaves ( and ) alone, and an unbalanced one ends the markdown link early (Quality, p/19#139): encode them too.
  return SOURCE_HREF + encodeURIComponent(JSON.stringify({ d: doc.docId, u: doc.url, t: doc.title, l: label })).replace(/[()]/g, c => (c === '(' ? '%28' : '%29'));
}

export function parseSourceHref(href: string | undefined): { docId: string; url: string | null; title: string; label: string } | null {
  if (!href?.startsWith(SOURCE_HREF)) return null;
  try {
    const o = JSON.parse(decodeURIComponent(href.slice(SOURCE_HREF.length))) as { d?: unknown; u?: unknown; t?: unknown; l?: unknown };
    return typeof o.d === 'string' ? { docId: o.d, url: typeof o.u === 'string' ? o.u : null, title: typeof o.t === 'string' ? o.t : o.d, label: typeof o.l === 'string' ? o.l : '' } : null;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'sources-offered-cited', level: 'warn', message: 'A source link href did not parse; the link is shown as plain text', error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack } });
    return null;
  }
}

const MD_LINK = /\[[^\]]*\]\([^)]*\)/g;

/** Splits markdown into [text, isLink] parts so an existing link is never touched. */
function splitLinks(text: string): Array<[string, boolean]> {
  const parts: Array<[string, boolean]> = [];
  let last = 0;
  for (const m of text.matchAll(MD_LINK)) {
    if (m.index > last) parts.push([text.slice(last, m.index), false]);
    parts.push([m[0], true]);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push([text.slice(last), false]);
  return parts;
}

/** The first eligible mention of each offered document's title in `markdown` becomes a markdown link to its source button (Design 2b: whole-word, two words or
 *  12 characters bare, else only inside quotes; not id-like; an existing link wins). The words and quotes stay as written. One text block in, one out. */
export function linkTitlesInText(markdown: string, offered: readonly OfferedDoc[]): string {
  let out = markdown;
  for (const doc of offered) {
    if (doc.idLike) continue;
    const title = linkableForm(doc.title, out); // the full title or the main title before a subtitle colon, whichever the text has
    if (!title) continue;
    const bareOk = isBare(title);
    const re = bareOk
      ? new RegExp(`(?<!${WORD})(${escapeRe(title)})(?!${WORD})`, 'iu')
      : new RegExp(`(["'‘“])(${escapeRe(title)})(["'’”])`, 'iu');
    let done = false;
    out = splitLinks(out).map(([part, isLink]) => {
      if (isLink || done || !re.test(part)) return part;
      done = true;
      const wrap = (t: string) => `[${t.replace(/[[\]]/g, c => `\\${c}`)}](${sourceHref(doc, t)})`;
      return bareOk ? part.replace(re, (_m, t: string) => wrap(t)) : part.replace(re, (_m, a: string, t: string, b: string) => `${a}${wrap(t)}${b}`);
    }).join('');
  }
  return out;
}
