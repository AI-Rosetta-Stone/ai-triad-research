// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2728 (t/2745; Design's rule on t/2740#2, accepted by Platform Architect on t/2740#7): a camp's colour on screen is a palette SLOT, never its manifest hex.
// When a topic binds, `--color-<prefix>` and `--color-<prefix>-bg` are pointed at the slot's static tokens (campPalette.css, four themes), so the CSS that
// reads the camp's colour token needs no edit and a theme change re-resolves them. A camp with no `slot` takes its position in the topic's order, with one WARN per topic
// (Shared Lib adds the field in t/2741 step 2; until it is on main every manifest takes this path). Pure: no DOM here, so it is testable without a page.

import type { TopicContext } from '@lib/topic/browser';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import './campPalette.css';

/** The palette slots in their fixed order: the position rule reads this order, and Situations keeps teal. */
export const CAMP_SLOTS = ['orange', 'blue', 'purple', 'rose', 'olive'] as const;
export type CampSlot = (typeof CAMP_SLOTS)[number];

const warned = new Set<string>();

function isSlot(v: unknown): v is CampSlot {
  return typeof v === 'string' && (CAMP_SLOTS as readonly string[]).includes(v);
}

/** Each camp's prefix with its slot: its own `slot` when it has a valid one, else its position in the topic's order (one WARN per topic). A sixth camp has no slot: it is left out. */
export function campSlotsOf(topic: TopicContext): Array<{ prefix: string; slot: CampSlot }> {
  const out: Array<{ prefix: string; slot: CampSlot }> = [];
  let positional = false;
  topic.camps.forEach((camp, i) => {
    const own = (camp as { slot?: unknown }).slot;
    if (isSlot(own)) { out.push({ prefix: camp.prefix, slot: own }); return; }
    positional = true;
    const slot = CAMP_SLOTS[i];
    if (slot) out.push({ prefix: camp.prefix, slot });
  });
  if (positional && !warned.has(topic.id)) {
    warned.add(topic.id);
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topic', level: 'warn',
      message: `topic "${topic.id}": a camp has no palette slot in its manifest; its colour follows its position (t/2728). Declare a slot (orange, blue, purple, rose or olive) for every camp.`,
    });
  }
  return out;
}

/** A reference to a palette token. Built from parts: the token-completeness test (t/2567) scans source text for var() references, and a template name has no fixed token to look up.
 *  That hides these names from the scan, so `campPalette.css.test.ts` is the check: it iterates CAMP_SLOTS and requires both tokens of every slot in all four themes. */
const ref = (name: string): string => ['var(', '--camp-', name, ')'].join('');

/** A reference to a camp's colour token, for inline styles. Built from parts for the same reason as `ref` (the token scan cannot look up a template name). */
export const campColorRef = (prefix: string): string => ['var(', '--color-', prefix, ')'].join('');

/** The same for the camp's tint token. */
export const campTintRef = (prefix: string): string => ['var(', '--color-', prefix, '-bg', ')'].join('');

/** t/2757: the inline style that hands a camp's colour and tint to a CSS rule as `--camp-color` and `--camp-tint`, so a stylesheet never names a camp. */
export const campVarsStyle = (prefix: string): Record<string, string> => ({ '--camp-color': campColorRef(prefix), '--camp-tint': campTintRef(prefix) });

/** The style rules that point each camp's colour tokens at its slot. On `:root` and every `[data-theme]` element so a var() is resolved against the theme in force there. */
export function campColorCss(topic: TopicContext): string {
  const decls = campSlotsOf(topic)
    .map(({ prefix, slot }) => `--color-${prefix}:${ref(slot)};--color-${prefix}-bg:${ref(`${slot}-bg`)};`)
    .join('');
  // t/2757: an element marked `data-camp="<prefix or key>"` gets the camp's colour and tint as `--camp-color` / `--camp-tint`, so no stylesheet names a camp.
  const marks = campSlotsOf(topic)
    .map(({ prefix }) => `[data-camp="${prefix}"],[data-camp="${topic.campByPrefix(prefix)?.key ?? prefix}"]{--camp-color:${campColorRef(prefix)};--camp-tint:${campTintRef(prefix)};}`)
    .join('');
  // Situations (an inquiry verdict's `cc`) is not one of the topic's camps: its mark points at the situations tokens.
  const sit = `[data-camp="cc"],[data-camp="sit"],[data-camp="situations"]{--camp-color:var(--color-sit);--camp-tint:var(--color-sit-bg);}`;
  return decls ? `:root,[data-theme]{${decls}}${marks}${sit}` : '';
}

/** Test hook. */
export function __resetCampColorWarningsForTests(): void { warned.clear(); }
