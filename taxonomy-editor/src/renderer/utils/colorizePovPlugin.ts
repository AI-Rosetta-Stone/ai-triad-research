// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import './colorizePov.css';
import { useMemo } from 'react';
import { visit, SKIP } from 'unist-util-visit';
import type { Root, Text, Parent } from 'mdast';
import type { Plugin, Pluggable } from 'unified';
import { useTopic } from '../topic/TopicProvider';

/** A camp the plugin colours: its display name and its prefix (the `--color-<prefix>` token). */
export interface PovCamp { label: string; prefix: string }
export interface ColorizePovOptions { camps: readonly PovCamp[] }

/** @deprecated [topic-wrapper] the AI topic's camps, used only while a caller has not moved to `useColorizePovPlugin()` (t/2757 S2b/S2c remove it). */
const AI_CAMPS: readonly PovCamp[] = [
  { label: 'Accelerationist', prefix: 'acc' },
  { label: 'Safetyist', prefix: 'saf' },
  { label: 'Skeptic', prefix: 'skp' },
];

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Remark plugin (t/2757 S2): wraps each camp name of `camps` in <span class="pov-name" style="--camp-name: var(--color-<prefix>)">
 * wherever it appears in markdown text. One CSS rule (colorizePov.css) reads --camp-name. Skips code blocks and inline code.
 * Without options it colours the AI topic's camps (deprecated default; the old `pov-acc|saf|skp` class is also emitted for them).
 */
export const remarkColorizePov: Plugin<[ColorizePovOptions?], Root> = (options) => {
  const camps = options?.camps ?? AI_CAMPS;
  const legacy = options?.camps === undefined;
  const byLabel = new Map(camps.map(c => [c.label.toLowerCase(), c.prefix]));
  const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
  if (labels.length === 0) return () => undefined;
  const re = new RegExp(`(${labels.join('|')})`, 'gi');
  return (tree) => {
    visit(tree, 'text', (node, index, parent) => {
      if (index == null || !parent) return;
      const value = (node as Text).value;
      re.lastIndex = 0;
      if (!re.test(value)) return;
      re.lastIndex = 0;

      // Text inside code blocks and inline code is never a 'text' node, so this visitor is not called there.
      const parts: object[] = [];
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(value)) !== null) {
        if (m.index > last) parts.push({ type: 'text', value: value.slice(last, m.index) });
        const prefix = byLabel.get(m[0].toLowerCase()) as string;
        parts.push({
          type: 'povName',
          data: { hName: 'span', hProperties: { className: legacy ? `pov-name pov-${prefix}` : 'pov-name', style: `--camp-name: var(--color-${prefix})` } },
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
