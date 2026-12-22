// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2762: which palette slot a camp's on-screen colour is, derived from the manifest (Design's I6 colour rule,
// t/2740#2). The slots themselves live in campPalette.css, one static block per theme; this module reads the
// manifest and produces the two things the app needs:
//   campSlotsOf(topic)   the slots in use, in camp order, for a test or a diagnostic
//   campColorCss(topic)  the CSS that binds each camp's --color-<prefix> and --bg-<prefix> tokens at its slot
// The slot is a declaration, not a lookup: a camp that names no slot falls back to its position and WARNs once,
// and a camp past the end of the palette is left out and WARNs once. Nothing here searches for a colour or mixes
// one at runtime — the rule the palette exists to keep.
import { CAMP_SLOTS, type CampSlot, type TopicContext } from '@lib/topic/browser';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import './campPalette.css';

/** The slot order is fixed by the schema; this is the same list, for the position fallback. */
const SLOT_ORDER: readonly CampSlot[] = CAMP_SLOTS;

const warned = new Set<string>();

function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'topic', level: 'warn',
    message,
  });
}

function isSlot(value: unknown): value is CampSlot {
  return typeof value === 'string' && (CAMP_SLOTS as readonly string[]).includes(value);
}

/** Test hook: forget which warnings were already emitted, so a test can count them. */
export function __resetCampColorWarningsForTests(): void {
  warned.clear();
}

/**
 * The slot each of a topic's camps occupies, in camp order. A camp that declares a valid slot takes it; one that
 * declares none takes its position in the list, with one WARN per topic. A camp past the end of the palette is
 * left out: its colour falls through to whatever --color-<prefix> resolves to. Nothing here searches for a
 * colour or mixes one at runtime — the rule the palette exists to keep.
 */
export function campSlotsOf(topic: TopicContext): Array<{ prefix: string; slot: CampSlot }> {
  const out: Array<{ prefix: string; slot: CampSlot }> = [];
  let positional = false;
  topic.camps.forEach((camp, i) => {
    const own = (camp as { slot?: unknown }).slot;
    if (isSlot(own)) { out.push({ prefix: camp.prefix, slot: own }); return; }
    positional = true;
    const slot = SLOT_ORDER[i];
    if (slot) out.push({ prefix: camp.prefix, slot });
  });
  if (positional) {
    warnOnce(topic.id, `topic "${topic.id}": a camp has no palette slot in its manifest; its colour follows its position (t/2762). Declare a slot (orange, blue, purple, rose or olive) for every camp.`);
  }
  return out;
}

/**
 * The CSS custom property a camp's colour is read through. The name is built in parts so that no token name is
 * a literal here; campPalette.css.test.ts is the check that the name resolves.
 */
export function campColorRef(prefix: string): string {
  return `var(--color-${prefix})`;
}

/** The CSS custom property a camp's tint is read through, for the same reason. */
export function campBgRef(prefix: string): string {
  return `var(--bg-${prefix})`;
}

/**
 * The bind for a topic's camps: each camp's --color-<prefix> and --bg-<prefix> tokens become references to its
 * palette slot. Rendered once, under TopicProvider (CampColorTokens). A topic switch is a full page load, so
 * there is nothing to tear down.
 */
export function campColorCss(topic: TopicContext): string {
  const rules = campSlotsOf(topic)
    .map(({ prefix, slot }) => `--color-${prefix}:var(--camp-${slot});--bg-${prefix}:var(--camp-${slot}-bg);`)
    .join('');
  return `:root,[data-theme]{${rules}}`;
}