// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S1: the context-swap proof. A context that differs from the built-in AI one (camps reordered and one dropped) changes what the
// camp-prefix to tab table produces, through the same entry points production uses: restorePath/goToPath (the route's restore gets the
// context), activateTool's deps.topic and collectionPathOf, and the small helpers the rail components call with useTopic()'s value.
// The characterisation test beside this one pins the built-in outputs; this one pins that they FOLLOW the context.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicContext, type TopicManifest } from '@lib/topic/browser';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { restorePath, goToPath } from '../navigation/restore';
import { collectionPathOf, createActivateDeps, activateTool } from '../navigation/activateTool';
import { clearToolMemory, recordPlace } from '../navigation/toolMemory';
import { tabOfPrefix, tabOfPrefixOrDefault, defaultCampPrefix, isCampTab, firstCampTab } from '../navigation/campTabs';

/** The skeptic first, then the safetyist; no accelerationist. */
function swapped(): TopicContext {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'swap-topic' };
  const [, saf, skp] = manifest.camps;
  manifest.camps = [skp, saf];
  return createTopicContext(manifest, { packRoot: '<test>' });
}

describe('the camp-prefix to tab table follows the topic context (t/1970 S1)', () => {
  beforeEach(() => {
    clearToolMemory();
    useTaxonomyStore.getState().setActiveTab('rosetta-stone');
  });

  it('tabOfPrefix: the swapped context has the camps it declares and Situations, not the dropped camp', () => {
    const topic = swapped();
    expect(tabOfPrefix(topic, 'skp')).toBe('skeptic');
    expect(tabOfPrefix(topic, 'saf')).toBe('safetyist');
    expect(tabOfPrefix(topic, 'sit')).toBe('situations');
    expect(tabOfPrefix(topic, 'acc')).toBeUndefined();
    expect(tabOfPrefix(BUILTIN_AI_CONTEXT, 'acc')).toBe('accelerationist');
  });

  it('the default camp is the first the topic declares, and a prefix it does not have falls back to its tab', () => {
    const topic = swapped();
    expect(defaultCampPrefix(topic)).toBe('skp');
    expect(defaultCampPrefix(BUILTIN_AI_CONTEXT)).toBe('acc');
    expect(tabOfPrefixOrDefault(topic, 'acc')).toBe('skeptic');
    expect(firstCampTab(topic)).toBe('skeptic');
    expect(firstCampTab(BUILTIN_AI_CONTEXT)).toBe('accelerationist');
  });

  it('isCampTab: the dropped camp is no longer a camp tab, Situations and tools never are', () => {
    const topic = swapped();
    expect(isCampTab(topic, 'safetyist')).toBe(true);
    expect(isCampTab(topic, 'accelerationist')).toBe(false);
    expect(isCampTab(topic, 'situations')).toBe(false);
    expect(isCampTab(topic, 'debate')).toBe(false);
    expect(isCampTab(BUILTIN_AI_CONTEXT, 'accelerationist')).toBe(true);
  });

  it('restorePath and goToPath: a camp the context has opens its tab; a camp it lacks opens nothing', () => {
    const topic = swapped();
    restorePath(topic, '/taxonomy/skp');
    expect(useTaxonomyStore.getState().activeTab).toBe('skeptic');
    useTaxonomyStore.getState().setActiveTab('rosetta-stone');
    goToPath(topic, '/taxonomy/saf');
    expect(useTaxonomyStore.getState().activeTab).toBe('safetyist');
    useTaxonomyStore.getState().setActiveTab('rosetta-stone');
    goToPath(topic, '/taxonomy/acc'); // the address pattern still admits it (phase 3 changes the patterns), the topic has no such camp
    expect(useTaxonomyStore.getState().activeTab).toBe('rosetta-stone');
  });

  it('collectionPathOf: the default camp of a taxonomy with nothing remembered is the first camp of the context', () => {
    expect(collectionPathOf(swapped(), 'taxonomy')).toBe('/taxonomy/skp');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'taxonomy')).toBe('/taxonomy/acc');
    expect(collectionPathOf(swapped(), 'taxonomy', '/taxonomy/saf?node=x')).toBe('/taxonomy/saf');
  });

  it('a click on Taxonomy that returns to a remembered camp shows THAT camp tab of the context (activateLast reads the tab through deps.topic)', () => {
    const topic = swapped();
    recordPlace({ path: '/taxonomy/saf?node=saf-beliefs-001', placeKey: 'taxonomy:saf-beliefs-001', label: 'Taxonomy: a node' });
    const setTab = vi.fn();
    const deps = {
      ...createActivateDeps(topic),
      history: { current: () => ({ path: '/chat', placeKey: 'chat:none', label: 'Chat', timestamp: 0 }) },
      placeKeyIfActive: (tab: string) => (tab === 'safetyist' ? 'taxonomy:saf-beliefs-001' : 'none'),
      setTab,
      goTo: vi.fn(),
      expect: vi.fn(),
      scrollTop: () => 0,
      restoreScroll: vi.fn(),
    };
    activateTool('taxonomy', 'last', deps);
    expect(setTab).toHaveBeenCalledWith('safetyist');
    expect(deps.goTo).not.toHaveBeenCalled();
  });

  it('activateTool with a swapped deps.topic opens the first camp of THAT context, through the real route', () => {
    const topic = swapped();
    const deps = createActivateDeps(topic);
    const goTo = vi.fn((path: string) => goToPath(topic, path));
    activateTool('taxonomy', 'collection', { ...deps, goTo });
    expect(goTo).toHaveBeenCalledWith('/taxonomy/skp');
    expect(useTaxonomyStore.getState().activeTab).toBe('skeptic');
  });
});
