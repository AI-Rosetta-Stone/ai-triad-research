// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: remark plugin that marks every glossary match in transcript Markdown as <span class="glossary-match"
// data-glossary-id>. Only plain text under paragraph-like parents is marked; text inside a link, a ref-link, a heading,
// code or another marked span is skipped (a button inside a button breaks keyboard use, spec §2). Matching is per text node.

import { visit, SKIP } from 'unist-util-visit';
import type { Root, Text, Parent } from 'mdast';
import type { Plugin } from 'unified';
import { findGlossaryMatches, type GlossaryMatch } from './matcher';
import type { DebateGlossaryEntry } from './types';

export const GLOSSARY_MATCH_CLASS = 'glossary-match';
const MARKABLE_PARENTS = new Set(['claimSentence', 'paragraph', 'emphasis', 'strong', 'delete', 'tableCell', 'listItem', 'blockquote']);

export const remarkGlossary: Plugin<[{ entries: DebateGlossaryEntry[]; markMatches?: (text: string) => GlossaryMatch[] }], Root> = (opts) => (tree) => {
  const entries = opts?.entries ?? [];
  const mark = opts?.markMatches;
  if (entries.length === 0 && !mark) return;
  // Text inside emphasis or strong inside a link ([**Unit 42**](url)) is link text: no button inside an <a>.
  const inLink = new Set<unknown>();
  visit(tree, (n) => { if (n.type === 'link' || n.type === 'linkReference') visit(n, 'text', (t) => { inLink.add(t); }); });
  visit(tree, 'text', (node, index, parent) => {
    if (index == null || !parent || !MARKABLE_PARENTS.has(parent.type) || inLink.has(node)) return;
    const value = (node as Text).value;
    const matches = mark ? mark(value) : findGlossaryMatches(value, entries);
    if (matches.length === 0) return;
    const parts: object[] = [];
    let last = 0;
    for (const m of matches) {
      if (m.start > last) parts.push({ type: 'text', value: value.slice(last, m.start) });
      parts.push({
        type: 'glossaryTerm',
        data: { hName: 'span', hProperties: { className: GLOSSARY_MATCH_CLASS, 'data-glossary-id': m.entryId } },
        children: [{ type: 'text', value: value.slice(m.start, m.end) }],
      });
      last = m.end;
    }
    if (last < value.length) parts.push({ type: 'text', value: value.slice(last) });
    (parent as unknown as Parent).children.splice(index, 1, ...(parts as Parameters<typeof Array.prototype.splice>[2][]));
    return [SKIP, index + parts.length] as const;
  });
};
