// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S1 (platform/topic separation, phase 2): characterisation, written BEFORE the camp-prefix to tab table moves to the topic
// context. It pins what the tables PRODUCE for the three AI camps (the tab a /taxonomy/<prefix> address opens, the default camp,
// the camp of a remembered taxonomy path), not the literals. It passes on the original code and, with the context argument added
// to the calls, unchanged after the change.

import { describe, it, expect, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { restorePath, goToPath } from '../navigation/restore';
import { collectionPathOf } from '../navigation/activateTool';
import { clearToolMemory } from '../navigation/toolMemory';

const TABS: Array<[string, string]> = [
  ['acc', 'accelerationist'],
  ['saf', 'safetyist'],
  ['skp', 'skeptic'],
  ['sit', 'situations'],
];

describe('the camp prefix of a /taxonomy address opens that camp tab (t/1970 S1)', () => {
  beforeEach(() => {
    clearToolMemory();
    useTaxonomyStore.getState().setActiveTab('rosetta-stone');
  });

  it.each(TABS)('restorePath("/taxonomy/%s") shows the %s tab with nothing selected', (prefix, tab) => {
    restorePath(BUILTIN_AI_CONTEXT, `/taxonomy/${prefix}`);
    expect(useTaxonomyStore.getState().activeTab).toBe(tab);
    expect(useTaxonomyStore.getState().selectedNodeId).toBeNull();
  });

  it.each(TABS)('goToPath("/taxonomy/%s") shows the %s tab', (prefix, tab) => {
    goToPath(BUILTIN_AI_CONTEXT, `/taxonomy/${prefix}`);
    expect(useTaxonomyStore.getState().activeTab).toBe(tab);
  });

  it('a node address opens the node in its camp tab', () => {
    restorePath(BUILTIN_AI_CONTEXT, '/taxonomy/skp?node=skp-beliefs-001');
    expect(useTaxonomyStore.getState().activeTab).toBe('skeptic');
    expect(useTaxonomyStore.getState().selectedNodeId).toBe('skp-beliefs-001');
  });

  it('an address with a prefix that is not a camp matches no taxonomy route (falls back to the landing page)', () => {
    restorePath(BUILTIN_AI_CONTEXT, '/taxonomy/xyz');
    expect(useTaxonomyStore.getState().activeTab).not.toBe('accelerationist');
    expect(useTaxonomyStore.getState().activeTab).not.toBe('safetyist');
    expect(useTaxonomyStore.getState().activeTab).not.toBe('skeptic');
  });
});

describe('the camp of a remembered taxonomy path (t/1970 S1)', () => {
  beforeEach(() => clearToolMemory());

  it.each(TABS)('collectionPathOf("taxonomy", "/taxonomy/%s?node=x") is the camp with nothing selected', (prefix) => {
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'taxonomy', `/taxonomy/${prefix}?node=x`)).toBe(`/taxonomy/${prefix}`);
  });

  it('with no path and nothing remembered it is the default camp, acc', () => {
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'taxonomy')).toBe('/taxonomy/acc');
  });

  it('a path that is not a taxonomy path gives the default camp', () => {
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'taxonomy', '/chat/c1')).toBe('/taxonomy/acc');
  });

  it('the other tools keep their fixed collection paths', () => {
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'debate')).toBe('/debate');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'chat')).toBe('/chat');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'rosetta-stone')).toBe('/');
  });
});
