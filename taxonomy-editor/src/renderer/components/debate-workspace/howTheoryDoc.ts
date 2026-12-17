// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: the pure part of the Theory and Mechanisms page (docs/debate-how-theory-and-mechanisms.md, t/1811). The page marks each Diagnostics item with a raw
// `<a id="x"></a>` line before its heading; react-markdown drops raw HTML, so the document is split at those lines and each chunk is rendered in its own
// element with a real id. Links are file-relative (the page lives in docs/): they are resolved against docs/ and become public GitHub links.

/** The folder the page lives in; its relative links are resolved from here. */
export const DOC_DIR = 'docs';

/** A posix join and normalize of `href` onto `base` ('../research/x.md' from 'docs' is 'research/x.md'); '..' above the repo root is dropped. */
export function resolveRelative(base: string, href: string): string {
  const out: string[] = [];
  for (const part of `${base}/${href}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop(); else out.push(part);
  }
  return out.join('/');
}

export interface TheoryChunk { id: string; markdown: string }
export interface TheoryDoc { intro: string; chunks: TheoryChunk[] }

const ANCHOR_LINE = /^[ \t]*<a id="([A-Za-z0-9_-]+)"><\/a>[ \t]*\r?$/;

/** The text before the first anchor, then one chunk per anchor (its heading and body), in page order. */
export function splitTheoryDoc(md: string): TheoryDoc {
  const lines = md.split('\n');
  const intro: string[] = [];
  const chunks: TheoryChunk[] = [];
  let current: { id: string; lines: string[] } | null = null;
  for (const line of lines) {
    const m = ANCHOR_LINE.exec(line);
    if (m) {
      if (current) chunks.push({ id: current.id, markdown: current.lines.join('\n').trim() });
      current = { id: m[1], lines: [] };
    } else if (current) current.lines.push(line);
    else intro.push(line);
  }
  if (current) chunks.push({ id: current.id, markdown: current.lines.join('\n').trim() });
  return { intro: intro.join('\n').trim(), chunks };
}

/** A link target of the page: an absolute URL stays, '#x' is an in-page jump, anything else is relative to docs/ and becomes a repo `docPath` (t/2480: rendered by the shared DocLink, which builds the address). */
export type TheoryLink = { kind: 'external'; href: string } | { kind: 'doc'; docPath: string; anchor?: string } | { kind: 'page'; id: string } | { kind: 'blocked' };

export function classifyTheoryLink(href: string): TheoryLink {
  if (href.startsWith('#')) return { kind: 'page', id: href.slice(1) };
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return /^(https:|mailto:)/i.test(href) ? { kind: 'external', href } : { kind: 'blocked' };
  const [file, anchor] = resolveRelative(DOC_DIR, href).split('#');
  return anchor ? { kind: 'doc', docPath: file, anchor } : { kind: 'doc', docPath: file };
}

/** The DOM id of a page chunk. */
export const theoryChunkDomId = (id: string): string => `how-${id}`;
