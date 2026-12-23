// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import './colorizePov.css';
import { visit, SKIP } from 'unist-util-visit';
import type { Root, Text, Parent } from 'mdast';
import { useMemo } from 'react';
import type { Plugin, Pluggable } from 'unified';
import { useTopic } from '../topic/TopicProvider';
import { campColorRef } from '../topic/campColors';

/** A camp the plugin colours: its display name and its prefix (the `--color-<prefix>` token). */
export interface PovCamp { label: string; prefix: string }
export interface ColorizePovCampsOptions { camps: readonly PovCamp[] }

/** The inline style of a camp-name span: one custom property (colorizePov.css reads it), as the CSS text hast wants. */
const campNameStyle = (prefix: string): string => Object.entries({ '--camp-name': campColorRef(prefix) }).map(([k, v]) => `${k}: ${v}`).join('; ');

const escapeRe = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Remark plugin (t/2757 S2): wraps each camp name of the REQUIRED `camps` option in <span class="pov-name" carrying the camp's colour token in --camp-name>.
 * One CSS rule (colorizePov.css) reads --camp-name. Holds no camp of its own: a site that forgets `camps` fails tsc. Skips code and inline code.
 */
export const remarkColorizePov: Plugin<[ColorizePovCampsOptions], Root> = (options) => {
  const byLabel = new Map(options.camps.map(c => [c.label.toLowerCase(), c.prefix]));
  const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
  if (labels.length === 0) return () => undefined;
  // Whole words only (Design, t/2757 S2d): the name, then an optional plural or possessive, not followed by a letter or digit, and not inside a longer word.
  const re = new RegExp(String.raw`(?<![\p{L}\p{N}_])(${labels.join('|')})(?:s'|s’|'s|’s|s)?(?![\p{L}\p{N}_])`, 'giu');
  return (tree) => {
    visit(tree, 'text', (node, index, parent) => {
      if (index == null || !parent) return;
      const value = (node as Text).value;
      re.lastIndex = 0;
      if (!re.test(value)) return;
      re.lastIndex = 0;
      const parts: object[] = [];
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(value)) !== null) {
        // A capital letter is required, for every topic: 'skeptic' in running text is the common noun, 'Skeptic' the camp.
        if (/^\p{Ll}/u.test(m[0])) continue; // only a LOWER-CASE first letter is plain: a digit, a symbol or a caseless script (CJK, Hebrew, Arabic) starts a camp name too
        if (m.index > last) parts.push({ type: 'text', value: value.slice(last, m.index) });
        const prefix = byLabel.get(m[1].toLowerCase()) as string;
        parts.push({
          type: 'povName',
          data: { hName: 'span', hProperties: { className: 'pov-name', style: campNameStyle(prefix) } },
          children: [{ type: 'text', value: m[0] }],
        });
        last = m.index + m[0].length;
      }
      if (last < value.length) parts.push({ type: 'text', value: value.slice(last) });
      (parent as unknown as Parent).children.splice(index, 1, ...(parts as Parameters<typeof Array.prototype.splice>[2][]));
      return [SKIP, index + parts.length] as const;
    });
  };
};

/** The plugin entry for the topic in force (memoised on the camps), for a component to put in its `remarkPlugins`. */
export function useColorizePovPlugin(): Pluggable {
  const camps = useTopic().camps;
  return useMemo<Pluggable>(() => [remarkColorizePov, { camps: camps.map(c => ({ label: c.label, prefix: c.prefix })) }], [camps]);
}
