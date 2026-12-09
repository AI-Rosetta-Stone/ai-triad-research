// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// local/no-scroll-ancestors (t/1689): element.scrollIntoView() and element.focus() scroll EVERY scrollable ancestor, overflow:hidden boxes
// included, so a fixed layout box can be scrolled and leave a blank band (t/1662, t/1680, t/1663). Use scrollWithin
// (renderer/utils/scrollWithin.ts), which moves only the intended scroller, and focus({ preventScroll: true }).
//
// FLAGS:  x.scrollIntoView(...)    and    x.focus()  /  x.focus({ ... })  without `preventScroll: true`.
// NOT flagged: x.focus({ preventScroll: true }), and x.focus(opts) where the options are not an inline object (unverifiable, left alone).
//
// BASELINE (ratchet), like local/no-bare-throw: one JSON of per-file counts, keyed by path relative to taxonomy-editor/. A file whose count
// rises above its entry, or any offender in an unlisted file, is reported; a count that falls is fine. Regenerate with
// `node eslint-rules/generate-scroll-ancestors-baseline.mjs` (from taxonomy-editor/). Ships at 'warn'; promotion to 'error' is T2 (t/4092).

import { readFileSync } from 'fs';
import { dirname, relative, resolve } from 'path';
import { fileURLToPath } from 'url';

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** @param {any} node */
function propertyName(node) {
  if (!node || node.type !== 'MemberExpression') return null;
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.computed && node.property.type === 'Literal' && typeof node.property.value === 'string') return node.property.value;
  return null;
}

/** @param {any} arg an ObjectExpression */
function hasPreventScrollTrue(arg) {
  return arg.properties.some((/** @type {any} */ p) =>
    p.type === 'Property' && !p.computed
    && ((p.key.type === 'Identifier' && p.key.name === 'preventScroll') || (p.key.type === 'Literal' && p.key.value === 'preventScroll'))
    && p.value.type === 'Literal' && p.value.value === true);
}

/**
 * Which messageId a call reports, or null.
 * @param {any} call a CallExpression node
 * @returns {'scrollIntoView' | 'focus' | null}
 */
export function scrollAncestorKind(call) {
  const name = propertyName(call.callee);
  if (name === 'scrollIntoView') return 'scrollIntoView';
  if (name !== 'focus') return null;
  const arg = call.arguments[0];
  if (!arg) return 'focus';
  if (arg.type === 'ObjectExpression') return hasPreventScrollTrue(arg) ? null : 'focus';
  return null;
}

/** Package-relative, forward-slash key for a linted file. */
export function baselineKey(filename) {
  return relative(PACKAGE_ROOT, filename).replace(/\\/g, '/');
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'scrollIntoView() and focus() without preventScroll scroll every ancestor; use scrollWithin / focus({ preventScroll: true }) (t/1689)' },
    messages: {
      scrollIntoView: 'scrollIntoView() scrolls every scrollable ancestor, overflow:hidden boxes included, and can shift the app layout ({{count}} in this file, baseline {{baseline}}). Use scrollWithin from renderer/utils/scrollWithin.ts (t/1689).',
      focus: 'focus() without { preventScroll: true } scrolls every scrollable ancestor and can shift the app layout ({{count}} in this file, baseline {{baseline}}). Pass { preventScroll: true }, then scrollWithin if the element must be in view (t/1689).',
      baselineLoadError: 'Could not load the no-scroll-ancestors baseline "{{path}}": {{error}}. Fix the path or regenerate it with eslint-rules/generate-scroll-ancestors-baseline.mjs.',
    },
    schema: [{
      type: 'object',
      properties: { baseline: { oneOf: [{ type: 'string' }, { type: 'object' }] } },
      additionalProperties: false,
    }],
  },

  create(context) {
    const opt = context.options[0]?.baseline;
    /** @type {Record<string, number> | null} */
    let baseline = null;
    /** @type {string | null} */
    let loadError = null;
    if (typeof opt === 'string') {
      try {
        const { __meta__, ...files } = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, opt), 'utf-8'));
        baseline = files;
      } catch (err) {
        loadError = err instanceof Error ? err.message : String(err);
      }
    } else if (opt && typeof opt === 'object') {
      const { __meta__, ...files } = /** @type {any} */ (opt);
      baseline = files;
    }

    /** @type {Array<{ node: any, kind: string }>} */
    const hits = [];
    return {
      CallExpression(node) {
        const kind = scrollAncestorKind(node);
        if (kind) hits.push({ node, kind });
      },
      'Program:exit'(program) {
        if (loadError) {
          context.report({ node: program, messageId: 'baselineLoadError', data: { path: String(opt), error: loadError } });
          return;
        }
        const key = typeof opt === 'object' && opt ? context.filename.replace(/\\/g, '/') : baselineKey(context.filename);
        const allowed = baseline ? (baseline[key] ?? 0) : 0;
        if (hits.length <= allowed) return;
        for (const { node, kind } of hits) {
          context.report({ node, messageId: /** @type {'scrollIntoView' | 'focus'} */ (kind), data: { count: String(hits.length), baseline: String(allowed) } });
        }
      },
    };
  },
};
