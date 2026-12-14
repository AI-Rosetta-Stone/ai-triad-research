// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { MemoryHistory } from './navHistory';
import {
  activateTool, collectionPathOf, isToolActive, isOnCollection, DOUBLE_CLICK_WINDOW_MS, __resetActivationForTest, type ActivateDeps,
} from './activateTool';
import {
  recordPlace, getToolState, keepScroll, __resetToolMemoryForTest, clearMemoryReturn, subscribeToolActivation, takeMemoryReturnNotice, QUICK_PASS_MS, type ToolId,
} from './toolMemory';
import type { TabId } from '../types/taxonomy';

// A model of the app for these rows: a place is (key, path, label); going to a path pushes it, or REPLACES it when the arrival was
// announced with expect() (what the nav subscriber does). Every place the history reaches is recorded in the tool memory, as index.ts does.
const PLACES: Record<string, { key: string; label: string }> = {
  '/': { key: 'rosetta-stone', label: 'Rosetta Stone' },
  '/debate': { key: 'debate:none', label: 'Debate' },
  '/debate/d1': { key: 'debate:d1', label: 'Debate: Pause on frontier AI' },
  '/debate/d1?view=brief': { key: 'debate:d1', label: 'Debate: Pause on frontier AI' },
  '/debate/gone': { key: 'debate:gone', label: 'Debate: Gone' },
  '/chat': { key: 'chat:none', label: 'Chat' },
  '/chat/c1': { key: 'chat:c1', label: 'Chat: A chat' },
  '/opeds': { key: 'opeds:none', label: 'Op-Ed Studies' },
  '/inquiry': { key: 'inquiry:none', label: 'Ask a Question' },
  '/taxonomy/acc': { key: 'taxonomy:none', label: 'Taxonomy: Accelerationist' },
  '/taxonomy/skp': { key: 'taxonomy:none', label: 'Taxonomy: Skeptic' },
  '/taxonomy/skp?node=n1': { key: 'taxonomy:n1', label: 'Taxonomy: A node' },
};

interface Harness {
  history: MemoryHistory;
  deps: ActivateDeps;
  clock: { t: number };
  gone: string[];
  restoredScroll: number[];
  scroll: { value: number };
  expected: Array<string | null>;
  held: Set<string>;
  /** The async arrival of an item the route started loading. */
  land: () => void;
}

function harness(start: string): Harness {
  const history = new MemoryHistory();
  history.subscribe(e => recordPlace(e, clock.t));
  const clock = { t: 100_000 };
  let expectedKey: string | null = null;
  const gone: string[] = [];
  const restoredScroll: number[] = [];
  const scroll = { value: 0 };
  const expected: Array<string | null> = [];
  const held = new Set<string>();
  const arrive = (path: string) => {
    const p = PLACES[path];
    if (!p) throw new Error(`no place for ${path}`);
    const entry = { path, placeKey: p.key, label: p.label };
    if (history.current()?.placeKey === p.key) { history.replace(entry); return; }
    if (expectedKey === p.key) { expectedKey = null; history.replace(entry); } else history.push(entry);
  };
  const pending: string[] = [];
  arrive(start);
  const tabPath: Record<string, string> = { debate: '/debate/d1', chat: '/chat/c1', 'rosetta-stone': '/', opeds: '/opeds', inquiry: '/inquiry', accelerationist: '/taxonomy/acc', skeptic: '/taxonomy/skp' };
  const deps: ActivateDeps = {
    topic: BUILTIN_AI_CONTEXT,
    history,
    // An item route clears the tool's open item first, so the interim place is the tool's collection; the item arrives with land().
    goTo: (path) => {
      if (path.includes('gone')) gone.push(path);
      const p = PLACES[path];
      if (p && !p.key.endsWith(':none') && p.key !== 'rosetta-stone' && !held.has(p.key.split(':')[0])) {
        arrive(Object.keys(PLACES).find(k => PLACES[k].key === `${p.key.split(':')[0]}:none`)!);
        pending.push(path);
        return;
      }
      arrive(path);
    },
    setTab: (tab: TabId) => arrive(tabPath[tab] ?? '/'),
    placeKeyIfActive: (tab: TabId) => (held.has(tab) ? PLACES[tabPath[tab]].key : PLACES[tabPath[tab]]?.key.replace(/:.*/, ':none') ?? 'x'),
    expect: (k) => { expected.push(k); expectedKey = k; },
    now: () => clock.t,
    scrollTop: () => scroll.value,
    restoreScroll: (top) => { restoredScroll.push(top); },
  };
  const land = () => { const path = pending.shift(); if (path) arrive(path); };
  return { history, deps, clock, gone, restoredScroll, scroll, expected, held, land };
}

beforeEach(() => { __resetToolMemoryForTest(); __resetActivationForTest(); clearMemoryReturn(); });

const keys = (h: Harness) => h.history.entries().map(e => e.placeKey);

describe('activateTool: click (mode last)', () => {
  it('goes to the tool last state: the instance, at its remembered view', () => {
    const h = harness('/debate/d1?view=brief');
    h.clock.t += 5000;
    activateTool('chat', 'last', h.deps);
    expect(h.history.current()?.placeKey).toBe('chat:none');
    h.clock.t += 5000;
    activateTool('debate', 'last', h.deps);
    h.land();
    expect(h.history.current()).toMatchObject({ path: '/debate/d1?view=brief', placeKey: 'debate:d1' });
  });

  it('goes to the collection for a tool with nothing remembered', () => {
    const h = harness('/');
    activateTool('opeds', 'last', h.deps);
    expect(h.history.current()?.placeKey).toBe('opeds:none');
  });

  it('does nothing on the tool that is already active (instance or collection)', () => {
    const h = harness('/debate/d1');
    activateTool('debate', 'last', h.deps);
    expect(keys(h)).toEqual(['debate:d1']);
    const g = harness('/chat');
    activateTool('chat', 'last', g.deps);
    expect(keys(g)).toEqual(['chat:none']);
  });

  it('a tool whose last state is its collection returns to the collection, not an old instance', () => {
    const h = harness('/debate/d1');
    activateTool('chat', 'last', h.deps);
    h.clock.t += 5000;
    activateTool('debate', 'collection', h.deps);
    activateTool('chat', 'last', h.deps);
    activateTool('debate', 'last', h.deps);
    h.land();
    expect(h.history.current()?.placeKey).toBe('debate:none');
  });

  it('shows the instance by switching tabs when the tool store still holds it (a running debate)', () => {
    const h = harness('/debate/d1');
    activateTool('chat', 'last', h.deps);
    h.held.add('debate');
    const before = h.expected.length;
    activateTool('debate', 'last', h.deps);
    expect(h.history.current()?.placeKey).toBe('debate:d1');
    expect(h.expected.length).toBe(before); // no async load to wait for
  });

  it('announces the arrival of an instance it has to load, so it replaces the interim entry', () => {
    const h = harness('/debate/d1');
    activateTool('chat', 'last', h.deps);
    activateTool('debate', 'last', h.deps);
    h.land();
    expect(h.expected).toContain('debate:d1');
    expect(keys(h)).toEqual(['debate:d1', 'chat:none', 'debate:d1']); // the interim collection entry was REPLACED by the arriving item: no extra step
  });

  it('restores a long-stay scroll and none for a quick pass', () => {
    const h = harness('/debate/d1');
    h.clock.t += QUICK_PASS_MS + 1000;
    h.scroll.value = 900;
    activateTool('chat', 'last', h.deps); // leaves debate with scroll 900 after a long stay
    h.clock.t += 1000;
    activateTool('debate', 'last', h.deps);
    h.land();
    expect(h.restoredScroll).toEqual([900]);

    const q = harness('/chat/c1');
    q.clock.t += 500;
    q.scroll.value = 700;
    activateTool('opeds', 'last', q.deps); // leaves chat 0.5 s after it opened: quick pass
    activateTool('chat', 'last', q.deps);
    expect(q.restoredScroll).toEqual([]);
  });

  it('keeps the scroll of the tool it leaves, not of the tool it arrives at', () => {
    const h = harness('/debate/d1');
    h.clock.t += QUICK_PASS_MS + 1;
    h.scroll.value = 321;
    activateTool('opeds', 'last', h.deps);
    expect(getToolState('debate')?.scrollTop).toBe(321);
    expect(getToolState('opeds')?.scrollTop).toBe(0);
  });
});

describe('activateTool: the collection (double-click, Shift+Enter, menu, tap on the active tool)', () => {
  it('from an instance of the active tool goes to the collection (and forgets the instance)', () => {
    const h = harness('/debate/d1');
    activateTool('debate', 'collection', h.deps);
    expect(h.history.current()?.placeKey).toBe('debate:none');
    expect(getToolState('debate')?.placeKey).toBe('debate:none');
  });

  it('from another tool goes to the collection, not the remembered instance', () => {
    const h = harness('/debate/d1');
    activateTool('chat', 'last', h.deps);
    h.clock.t += 10_000;
    activateTool('debate', 'collection', h.deps);
    expect(h.history.current()?.placeKey).toBe('debate:none');
  });

  it('does nothing on the collection of the active tool', () => {
    const h = harness('/debate');
    activateTool('debate', 'collection', h.deps);
    expect(keys(h)).toEqual(['debate:none']);
  });

  it('Taxonomy goes to the camp the user is in, with nothing selected', () => {
    const h = harness('/taxonomy/skp?node=n1');
    activateTool('taxonomy', 'collection', h.deps);
    expect(h.history.current()).toMatchObject({ path: '/taxonomy/skp', placeKey: 'taxonomy:none' });
  });

  it('Taxonomy from another tool goes to the camp it was last in', () => {
    const h = harness('/taxonomy/skp?node=n1');
    activateTool('chat', 'last', h.deps);
    activateTool('taxonomy', 'collection', h.deps);
    expect(h.history.current()?.path).toBe('/taxonomy/skp');
  });

  it('Rosetta Stone has a collection too: home', () => {
    const h = harness('/chat');
    activateTool('rosetta-stone', 'collection', h.deps);
    expect(h.history.current()?.placeKey).toBe('rosetta-stone');
  });

  it('collectionPathOf covers every tool', () => {
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'debate')).toBe('/debate');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'chat')).toBe('/chat');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'opeds')).toBe('/opeds');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'inquiry')).toBe('/inquiry');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'rosetta-stone')).toBe('/');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'taxonomy', '/taxonomy/saf?node=x')).toBe('/taxonomy/saf');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'taxonomy')).toBe('/taxonomy/acc');
  });
});

describe('activateTool: a double-click is ONE history entry', () => {
  it('click then double-click on an inactive tool with a remembered instance: Back returns to where the user was', () => {
    const h = harness('/debate/d1');
    h.clock.t += 5000;
    activateTool('chat', 'last', h.deps);
    h.clock.t += 5000;
    const before = keys(h); // [debate:d1, chat:none]
    // dblclick fires click, click, dblclick: the first click navigates, the second is the active no-op, the dblclick goes to the collection
    activateTool('debate', 'last', h.deps);
    h.land();
    h.clock.t += 80;
    activateTool('debate', 'last', h.deps);
    h.clock.t += 80;
    activateTool('debate', 'collection', h.deps);
    expect(keys(h)).toEqual([...before, 'debate:none']); // ONE entry for the whole gesture, not the instance AND the collection
    expect(h.history.current()?.placeKey).toBe('debate:none');
    h.history.back();
    expect(h.history.current()?.placeKey).toBe('chat:none');
  });

  it('pushes two entries when the second activation is outside the double-click window (two separate gestures)', () => {
    const h = harness('/debate/d1');
    h.clock.t += 5000;
    activateTool('chat', 'last', h.deps);
    activateTool('debate', 'last', h.deps);
    h.land();
    h.clock.t += DOUBLE_CLICK_WINDOW_MS + 1;
    activateTool('debate', 'collection', h.deps);
    expect(keys(h)).toEqual(['debate:d1', 'chat:none', 'debate:d1', 'debate:none']);
  });

  it('a double-click on the active tool on an instance pushes one collection entry', () => {
    const h = harness('/debate/d1');
    activateTool('debate', 'last', h.deps); // click: nothing
    activateTool('debate', 'collection', h.deps);
    expect(keys(h)).toEqual(['debate:d1', 'debate:none']);
  });

  it('when the first click item is still loading, the double-click stops waiting for it', () => {
    const h = harness('/debate/d1');
    activateTool('chat', 'last', h.deps);
    activateTool('debate', 'last', h.deps);
    // the item has not arrived: the interim place is the collection
    expect(h.history.current()?.placeKey).toBe('debate:none');
    h.clock.t += 50;
    activateTool('debate', 'collection', h.deps);
    expect(h.expected[h.expected.length - 1]).toBeNull();
  });
});

describe('activateTool: helpers', () => {
  it('isToolActive and isOnCollection read the current place', () => {
    const h = harness('/debate/d1');
    expect(isToolActive('debate', h.history)).toBe(true);
    expect(isToolActive('chat', h.history)).toBe(false);
    expect(isOnCollection('debate', h.history)).toBe(false);
    activateTool('debate', 'collection', h.deps);
    expect(isOnCollection('debate', h.history)).toBe(true);
  });

  it('keepScroll is applied through the memory the harness records', () => {
    const h = harness('/chat/c1');
    h.clock.t += QUICK_PASS_MS + 1;
    keepScroll('chat' as ToolId, 55, h.clock.t);
    expect(getToolState('chat')?.scrollTop).toBe(55);
  });
});

describe('activateTool: the live-region announcement and the stale instance', () => {
  it('announces "{Tool} list" before a navigation to a collection and the place own label before an instance', () => {
    const seen: Array<string | null> = [];
    const off = subscribeToolActivation(t => seen.push(t));
    const h = harness('/debate/d1');
    activateTool('chat', 'last', h.deps); // chat has nothing remembered: its list
    activateTool('debate', 'last', h.deps); // the remembered instance: the place's own label
    h.land();
    h.clock.t += DOUBLE_CLICK_WINDOW_MS + 1;
    activateTool('debate', 'collection', h.deps);
    off();
    expect(seen).toEqual(['Chat list', null, 'Debate list']);
  });

  it('announces nothing when the gesture does nothing (the tool is already there)', () => {
    const seen: Array<string | null> = [];
    const off = subscribeToolActivation(t => seen.push(t));
    const h = harness('/debate/d1');
    activateTool('debate', 'last', h.deps);
    activateTool('chat', 'collection', h.deps); // chat is not active: this one navigates
    seen.length = 0;
    activateTool('chat', 'collection', h.deps); // already on the collection
    off();
    expect(seen).toEqual([]);
  });

  it('a stale instance: the route falls back to the library, the memory becomes the collection, and the line is the spec one', () => {
    const h = harness('/debate/gone');
    activateTool('chat', 'last', h.deps);
    h.clock.t += 5000;
    activateTool('debate', 'last', h.deps); // returns through the memory, the item will not load
    expect(h.gone).toEqual(['/debate/gone']);
    // what resyncToState does when the load fails: the current (interim) entry is replaced by the library the app shows
    h.history.replace({ path: '/debate', placeKey: 'debate:none', label: 'Debate' });
    expect(getToolState('debate')?.placeKey).toBe('debate:none'); // forgotten: being at the collection is the forgetting
    expect(takeMemoryReturnNotice('debate', h.clock.t)).toBe('That debate is no longer available. Showing your list.');
    activateTool('chat', 'last', h.deps);
    activateTool('debate', 'last', h.deps);
    expect(h.history.current()?.placeKey).toBe('debate:none'); // the next click lands on the list, no second error
  });
});
