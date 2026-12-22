// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1186 acceptance 6: a deep link to a tool that moved under Advanced (Situations is a camp-like tab; Conflicts, Cruxes,
// Summaries, Validation, Organizations are tab routes) still opens it in Simple view: the routes decide by path only, never
// by the reader's view mode, so a link from inside the app (a crux link) has no dead end and forces no mode switch.

import { describe, it, expect, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import fs from 'node:fs';
import path from 'node:path';

const setActiveTab = vi.fn();
vi.mock('../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(() => ({}), { getState: () => ({ setActiveTab, navigateToConflict: vi.fn() }) }),
}));
vi.mock('../hooks/useOpEdStore', () => ({ useOpEdStore: { getState: () => ({}) } }));
vi.mock('../hooks/useDebateStore', () => ({ useDebateStore: { getState: () => ({}) } }));
vi.mock('../hooks/useChatStore', () => ({ useChatStore: { getState: () => ({}) } }));
vi.mock('../hooks/useCommunityStore', () => ({ useCommunityStore: { getState: () => ({}) } }));
const openList = vi.fn();
vi.mock('../hooks/useInquiryStore', () => ({ useInquiryStore: { getState: () => ({ openList }) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { findRoute } from './appRoutes';
import { NAV_ITEMS, getVisibleNavItems } from '../data/navConfig';

describe('deep links to support tools (t/1186)', () => {
  it.each(['conflicts', 'cruxes', 'summaries', 'validation', 'organizations'])('/%s opens its tab', (tab) => {
    setActiveTab.mockClear();
    const match = findRoute(`/${tab}`, BUILTIN_AI_CONTEXT);
    expect(match, `no route for /${tab}`).not.toBeNull();
    match!.route.restore(match!.params, new URLSearchParams());
    expect(setActiveTab).toHaveBeenCalledWith(tab);
  });

  // t/1283 (PI D-21 a): Ask a Question is Advanced only, but a link to it still opens the tool in Simple view.
  it('/inquiry opens the inquiry tab even in Simple view, where the rail has no inquiry item', () => {
    setActiveTab.mockClear();
    const match = findRoute('/inquiry', BUILTIN_AI_CONTEXT);
    expect(match, 'no route for /inquiry').not.toBeNull();
    match!.route.restore(match!.params, new URLSearchParams());
    expect(setActiveTab).toHaveBeenCalledWith('inquiry');
    expect(openList).toHaveBeenCalled();
    const simpleRail = getVisibleNavItems(NAV_ITEMS, { flags: {}, isAdmin: false, viewMode: 'simple' }).map(i => i.id);
    expect(simpleRail).not.toContain('inquiry');
  });

  it('the route table never reads the view mode, so Simple view cannot block a deep link', () => {
    const source = fs.readFileSync(path.join(__dirname, 'appRoutes.ts'), 'utf8');
    expect(source).not.toMatch(/preferencesStore|viewMode/);
  });
});
