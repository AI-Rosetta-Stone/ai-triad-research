// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Regression for t/2599: the Op-Eds nav item is gated on `env-electron-opeds`. The bug
// was that Toolbar/HamburgerMenu READ the flag but omitted it from the `navCtx.flags`
// passed to getVisibleNavItems — and getVisibleNavItems treats an absent flag as falsy
// (`!ctx.flags[item.gate.flag]`), so the gate could never pass, hiding the tool even
// with the flag ON. These assert the gate BOTH ways plus the omitted-flag case, which
// is the class of miss that hid this (flag read but not threaded into the nav context).

import { describe, it, expect } from 'vitest';
import { NAV_ITEMS, getVisibleNavItems, getItemsByTier, getSecondaryByGroup } from './navConfig';

const hasOpeds = (flags: Record<string, boolean>): boolean =>
  getVisibleNavItems(NAV_ITEMS, { flags, isAdmin: false }).some(i => i.id === 'opeds');

describe('navConfig — env-electron-opeds gate (t/2599)', () => {
  it('shows the Op-Eds item when the flag is present and true', () => {
    expect(hasOpeds({ 'env-electron-opeds': true })).toBe(true);
  });

  it('hides the Op-Eds item when the flag is present and false', () => {
    expect(hasOpeds({ 'env-electron-opeds': false })).toBe(false);
  });

  it('hides the Op-Eds item when the flag is OMITTED from navCtx — the t/2599 bug', () => {
    // Toolbar/HamburgerMenu built navCtx.flags without env-electron-opeds; an absent
    // flag is falsy, so the item was always filtered out even with the flag on.
    expect(hasOpeds({ 'env-electron-summaries': true })).toBe(false);
  });

  it('gate is independent — the summaries flag does not reveal Op-Eds', () => {
    expect(hasOpeds({ 'env-electron-summaries': true, 'env-electron-opeds': false })).toBe(false);
  });
});

describe('navConfig — Op-Eds OR-of-flags per-build reveal (t/2633)', () => {
  // Op-Eds is gated on anyFlag ['env-electron-opeds','env-web-opeds'] so each build reveals
  // it via its OWN flag: Electron delivers env-electron-opeds, web delivers env-web-opeds.
  it('shows Op-Eds when only the WEB flag is on (web reveal; electron flag absent)', () => {
    expect(hasOpeds({ 'env-web-opeds': true })).toBe(true);
  });

  it('shows Op-Eds when only the ELECTRON flag is on (desktop reveal; web flag absent)', () => {
    expect(hasOpeds({ 'env-electron-opeds': true })).toBe(true);
  });

  it('hides Op-Eds when BOTH build flags are off/absent', () => {
    expect(hasOpeds({ 'env-electron-opeds': false, 'env-web-opeds': false })).toBe(false);
    expect(hasOpeds({})).toBe(false);
  });

  it('shows Op-Eds when both flags are on', () => {
    expect(hasOpeds({ 'env-electron-opeds': true, 'env-web-opeds': true })).toBe(true);
  });
});

describe('navConfig — primary tier order (t/1186, Design t/1186#3, PI-approved F4 sketch plus Ask a Question)', () => {
  it('is rosetta-stone, debate, chat, opeds, taxonomy, inquiry, search (t/1283, then t/1414: Ask a Question sits below Taxonomy)', () => {
    expect(getItemsByTier(NAV_ITEMS, 'primary').map(i => i.id)).toEqual([
      'rosetta-stone', 'debate', 'chat', 'opeds', 'taxonomy', 'inquiry', 'search',
    ]);
  });

  it('t/1283: Ask a Question (inquiry) is visible in Advanced view only', () => {
    const ids = (viewMode: 'simple' | 'advanced' | undefined) =>
      getVisibleNavItems(NAV_ITEMS, { flags: {}, isAdmin: false, viewMode }).map(i => i.id);
    expect(ids('simple')).not.toContain('inquiry');
    expect(ids(undefined)).not.toContain('inquiry');
    expect(ids('advanced')).toContain('inquiry');
    expect(ids('advanced').indexOf('inquiry')).toBe(ids('advanced').indexOf('taxonomy') + 1); // t/1414: right after Taxonomy
    expect(ids('simple').slice(0, 3)).toEqual(['rosetta-stone', 'debate', 'chat']);
    // t/1414: the full left-rail order in both views (Op-Eds is flag-gated and absent here).
    expect(ids('simple').filter(i => ['rosetta-stone', 'debate', 'chat', 'taxonomy', 'search', 'inquiry'].includes(i))).toEqual(['rosetta-stone', 'debate', 'chat', 'taxonomy', 'search']);
    expect(ids('advanced').filter(i => ['rosetta-stone', 'debate', 'chat', 'taxonomy', 'search', 'inquiry'].includes(i))).toEqual(['rosetta-stone', 'debate', 'chat', 'taxonomy', 'inquiry', 'search']);
  });

  it('gives every primary entry a one-line purpose hint', () => {
    for (const item of getItemsByTier(NAV_ITEMS, 'primary')) {
      expect(item.hint, `${item.id} has no hint`).toBeTruthy();
      expect(item.hint!.length).toBeLessThan(80);
    }
    expect(NAV_ITEMS.find(i => i.id === 'debate')?.hint).toBe('Understand a question: three perspectives argue it');
    expect(NAV_ITEMS.find(i => i.id === 'inquiry')?.hint).toBe('Type your own question');
  });
});

describe('navConfig — topic tool visibility (t/2587)', () => {
  const ctx = { flags: {}, isAdmin: true, viewMode: 'advanced' as const };
  const ids = (offeredTools?: 'all' | readonly string[]) => getVisibleNavItems(NAV_ITEMS, { ...ctx, offeredTools }).map(i => i.id);

  it('a reading-only topic keeps reading and the system actions, and hides every tool and the whole Advanced drawer (Design, t/2588)', () => {
    const shown = ids([]);
    for (const id of ['debate', 'chat', 'opeds', 'community', 'inquiry', 'edit', 'edges', 'policyDashboard', 'vocabulary', 'lineage',
      'situations', 'conflicts', 'cruxes', 'summaries', 'validation', 'entities', 'fallacy', 'calibration', 'organizations', 'prompts']) expect(shown, id).not.toContain(id);
    for (const id of ['rosetta-stone', 'taxonomy', 'search', 'help', 'settings']) expect(shown, id).toContain(id);
    expect(getSecondaryByGroup(getVisibleNavItems(NAV_ITEMS, { ...ctx, offeredTools: [] }))).toEqual([]);
  });

  it('a topic that offers a tool by id shows that entry in its drawer', () => {
    expect(ids(['conflicts'])).toContain('conflicts');
    expect(ids(['conflicts'])).not.toContain('cruxes');
  });

  it('offering one tool shows only that tool, and all/undefined keeps legacy visibility', () => {
    const one = ids(['debate']);
    expect(one).toContain('debate');
    expect(one).not.toContain('chat');
    expect(one).not.toContain('edges');
    expect(one).toContain('taxonomy');
    expect(ids('all')).toEqual(ids(undefined));
  });
});

describe('navConfig — Rosetta Stone entry (t/4543)', () => {
  it('is gate-free and ungrouped, so it always shows and routes to the rosetta-stone tab', () => {
    const item = NAV_ITEMS.find(i => i.id === 'rosetta-stone');
    expect(item).toBeDefined();
    expect(item?.gate).toBeUndefined();
    expect(item?.action).toEqual({ type: 'switchTab', target: 'rosetta-stone' });
  });
});
