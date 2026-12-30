// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md): the statement line, the Sources panel and the in-text title links.
// t/3787: which documents were offered and which are cited is decided in lib/debate/sourcesCited.ts, the same rules the exports use; re-exported here.
// This file keeps what only the screen needs: the count line and the title links.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { linkableForm, type OfferedDoc } from '@lib/debate/sourcesCited';

export {
  attributionTitles, citedDocIds, isIdLikeTitle, linkableForm, linkableInText, offeredDocsOf, titleForms, titleInText,
  type DocMetaLike, type OfferedDoc, type TitleSource,
} from '@lib/debate/sourcesCited';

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

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORD = '[\\p{L}\\p{N}]';
/** The same test lib's linkableForm applies: a title long enough to link without quotes (it is not exported there). */
const isBare = (t: string): boolean => t.split(/\s+/).length >= 2 || t.length >= 12;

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
