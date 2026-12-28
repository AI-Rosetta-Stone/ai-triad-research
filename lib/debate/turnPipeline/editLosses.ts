// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * What a rewrite of a statement dropped that a reader would miss: a figure, a link, or the title of a source it named (t/3624). Pure text
 * work, no AI call. A figure is the one in `unsupportedFigures.ts`, compared by value and kind, so "45 million" and "45M" are the same.
 */

import { checkFigures } from '../unsupportedFigures.js';
import type { DocTitleMap, DocMetaMap } from '../evidenceFromSummaries.js';

const LINK = /https?:\/\/[^\s)\]>"']+/g;
const linksOf = (text: string): string[] => (text.match(LINK) ?? []).map(url => url.replace(/[.,;:]+$/, ''));

const plain = (text: string): string => text.toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ');

/** The shortest title looked for, the same as the step that turns a title into a link. */
const MIN_TITLE = 5;

const titlesOf = (docs: DocTitleMap | DocMetaMap | undefined): string[] =>
  Object.values(docs ?? {}).map(doc => (typeof doc === 'string' ? doc : doc.title)).filter(title => !!title && title.length >= MIN_TITLE);

/** "45M" and "26B" written out: the figure reader takes a lone "m" after a count for metres, which a capital M is not. */
const scalesWrittenOut = (text: string): string => text.replace(/(\d)M\b/g, '$1 million').replace(/(\d)B\b/g, '$1 billion');

/** Each thing `before` states that `after` no longer does, named for a log line. Empty when nothing was dropped. */
export function lostInEdit(before: string, after: string, docs?: DocTitleMap | DocMetaMap): string[] {
  const figures = checkFigures(scalesWrittenOut(before), [scalesWrittenOut(after)]).unsupported.map(f => `figure ${f.text}`);
  const kept = new Set(linksOf(after));
  const links = [...new Set(linksOf(before))].filter(url => !kept.has(url)).map(url => `link ${url}`);
  const [was, now] = [plain(before), plain(after)];
  const titles = titlesOf(docs).filter(title => was.includes(plain(title)) && !now.includes(plain(title))).map(title => `source "${title}"`);
  return [...figures, ...links, ...titles];
}
