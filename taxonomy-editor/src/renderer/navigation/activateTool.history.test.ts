// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936 (docs/ux/navigation-tool-memory.md section 4): going to a tool's collection from another tool is ONE navigation, whichever
// gesture asked for it. These rows run the REAL route restores, the real stores and the real nav subscriber on a MemoryHistory
// (the model in activateTool.test.ts cannot see a restore that switches the tab before it clears the open item).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// closeDebate() talks to the bridge: every call is a resolved no-op.
vi.mock('@bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setActiveDebateId: () => {},
  api: new Proxy({}, { get: () => () => Promise.resolve(undefined) }),
}));

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { MemoryHistory } from './navHistory';
import { installNavSubscriber } from './subscriber';
import { activateTool, __resetActivationForTest } from './activateTool';
import { expectReplace } from './index';
import { placeOf, type AppState } from './placeOf';
import { goToPath } from './restore';
import { __resetToolMemoryForTest, recordPlace } from './toolMemory';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { useDebateStore } from '../hooks/useDebateStore';
import { useChatStore } from '../hooks/useChatStore';
import { useOpEdStore } from '../hooks/useOpEdStore';
import { useInquiryStore } from '../hooks/useInquiryStore';
import type { NavHistory } from './types';

let history: MemoryHistory;
let stop: () => void;

function openDebate(): void {
  useDebateStore.setState({ activeDebateId: 'd1', activeDebate: { id: 'd1', topic: { original: 'Pause', final: 'Pause on frontier AI' } } as never });
}

function depsFor(h: MemoryHistory) {
  return {
    history: h as Pick<NavHistory, 'current'>,
    topic: BUILTIN_AI_CONTEXT,
    goTo: (path: string) => goToPath(BUILTIN_AI_CONTEXT, path),
    setTab: (tab: Parameters<ReturnType<typeof useTaxonomyStore.getState>['setActiveTab']>[0]) => useTaxonomyStore.getState().setActiveTab(tab),
    placeKeyIfActive: () => '',
    expect: () => {},
    now: () => Date.now(),
    scrollTop: () => 0,
    restoreScroll: () => {},
  };
}

function readAppStateForTest(): AppState {
  const taxonomyStore = useTaxonomyStore.getState();
  return { taxonomyStore, debateStore: useDebateStore.getState(), chatStore: useChatStore.getState(), opEdStore: useOpEdStore.getState(), inquiryStore: useInquiryStore.getState(), activeTab: taxonomyStore.activeTab };
}

const lengthOf = (h: MemoryHistory): number => h.entries().length;

beforeEach(() => {
  __resetToolMemoryForTest();
  __resetActivationForTest();
  history = new MemoryHistory();
  history.subscribe(e => recordPlace(e));
  useDebateStore.setState({ activeDebateId: null, activeDebate: null });
  useChatStore.setState({ activeChatId: null, activeChat: null, activeCommunityChat: null });
  useTaxonomyStore.setState({ activeTab: 'chat', selectedNodeId: null } as never);
  stop = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: useTaxonomyStore, debate: useDebateStore, chat: useChatStore, opEd: useOpEdStore, inquiry: useInquiryStore }, history, (path) => goToPath(BUILTIN_AI_CONTEXT, path));
});
afterEach(() => stop());

describe('the collection of another tool is one history entry', () => {
  it('Debate with an open debate in its store: the collection gesture adds exactly one entry and Back returns to Chat', () => {
    openDebate();
    const before = lengthOf(history);
    activateTool('debate', 'collection', depsFor(history));
    expect(history.current()?.placeKey).toBe('debate:none');
    expect(lengthOf(history)).toBe(before + 1);
    history.back();
    expect(history.current()?.placeKey).toBe('chat:none');
  });

  it('Taxonomy with a node still selected in its store: the collection shows no node, in one entry', () => {
    useTaxonomyStore.setState({ activeTab: 'chat', selectedNodeId: 'acc-beliefs-001' } as never);
    const before = lengthOf(history);
    activateTool('taxonomy', 'collection', depsFor(history));
    expect(useTaxonomyStore.getState().selectedNodeId).toBeNull();
    expect(history.current()?.placeKey).toBe('taxonomy:none');
    expect(lengthOf(history)).toBe(before + 1);
  });

  it('Taxonomy active on a node: the collection gesture clears the selection and lands on the camp list (the context item and the List button)', () => {
    useTaxonomyStore.setState({ activeTab: 'accelerationist', selectedNodeId: 'acc-beliefs-001' } as never);
    history.push({ path: '/taxonomy/acc?node=acc-beliefs-001', placeKey: 'taxonomy:acc-beliefs-001', label: 'Taxonomy: A node' });
    activateTool('taxonomy', 'collection', depsFor(history));
    expect(useTaxonomyStore.getState().selectedNodeId).toBeNull();
    expect(useTaxonomyStore.getState().activeTab).toBe('accelerationist');
    expect(history.current()?.placeKey).toBe('taxonomy:none');
  });
});

describe('Taxonomy remembered on a node, user went to Chat: every collection gesture lands on the camp list (t/1936, capture p/25#1078)', () => {
  function openNodeThenChat(): void {
    useTaxonomyStore.setState({ activeTab: 'accelerationist', selectedNodeId: null } as never);
    useTaxonomyStore.getState().navigateToNode('accelerationist', 'acc-beliefs-001');
    // the subscriber records the node as Taxonomy's place; the user then clicks Chat
    activateTool('chat', 'last', depsFor(history));
  }

  it('a collection activation from Chat shows the camp list: URL without the node, one entry, Back returns to Chat', () => {
    openNodeThenChat();
    expect(history.current()?.placeKey).toBe('chat:none');
    const before = lengthOf(history);
    activateTool('taxonomy', 'collection', depsFor(history));
    expect(history.current()?.path).toBe('/taxonomy/acc');
    expect(history.current()?.placeKey).toBe('taxonomy:none');
    expect(useTaxonomyStore.getState().selectedNodeId).toBeNull();
    expect(lengthOf(history)).toBe(before + 1);
    history.back();
    expect(history.current()?.placeKey).toBe('chat:none');
  });
});

describe('the collection gesture on Taxonomy skips the camp auto-select once (t/1936)', () => {
  it('Taxonomy collection activation marks the arrival so the camp opens with nothing selected; Chat does not', async () => {
    const { takeCollectionArrival } = await import('./toolMemory');
    activateTool('chat', 'collection', depsFor(history));
    expect(takeCollectionArrival()).toBe(false);
    activateTool('taxonomy', 'collection', depsFor(history));
    expect(takeCollectionArrival()).toBe(true);
    expect(takeCollectionArrival()).toBe(false);
  });

  // The hook runs on a camp change only: when Taxonomy is already on screen the camp does not change, nothing consumes the mark, and a REAL
  // navigation within the next 3 s (another camp tab) would wrongly skip its auto-select. So no mark unless the camp tab will mount.
  it('Taxonomy already on screen (on a node or on its list): the gesture leaves NO mark behind for a later real navigation', async () => {
    const { takeCollectionArrival } = await import('./toolMemory');
    useTaxonomyStore.setState({ activeTab: 'accelerationist', selectedNodeId: 'acc-beliefs-001' } as never);
    history.push({ path: '/taxonomy/acc?node=acc-beliefs-001', placeKey: 'taxonomy:acc-beliefs-001', label: 'Taxonomy: A node' });
    activateTool('taxonomy', 'collection', depsFor(history));
    expect(history.current()?.placeKey).toBe('taxonomy:none');
    expect(takeCollectionArrival()).toBe(false);
    activateTool('taxonomy', 'collection', depsFor(history)); // already on the list: a no-op
    expect(takeCollectionArrival()).toBe(false);
  });

  it('Taxonomy NOT on screen: the camp tab mounts after the gesture, so the mark is set for it to consume', async () => {
    const { takeCollectionArrival } = await import('./toolMemory');
    useTaxonomyStore.setState({ activeTab: 'accelerationist', selectedNodeId: 'acc-beliefs-001' } as never);
    history.push({ path: '/chat', placeKey: 'chat:none', label: 'Chat' });
    activateTool('taxonomy', 'collection', depsFor(history));
    expect(takeCollectionArrival()).toBe(true);
  });
});

describe('Taxonomy remembered on a node, user went to Chat: a DOUBLE-CLICK is one entry and Back returns to Chat (t/1936, capture p/25#1078 #10)', () => {
  const realDeps = () => ({ ...depsFor(history), placeKeyIfActive: (tab: never) => placeOf(BUILTIN_AI_CONTEXT, { ...readAppStateForTest(), activeTab: tab }).placeKey, expect: expectReplace });

  function openNodeThenChat(): void {
    useTaxonomyStore.setState({ activeTab: 'accelerationist', selectedNodeId: null } as never);
    useTaxonomyStore.getState().navigateToNode('accelerationist', 'acc-beliefs-001');
    activateTool('chat', 'last', realDeps());
  }

  it('click then double-click on Taxonomy: one entry more than before, the collection shows, Back returns to Chat', () => {
    openNodeThenChat();
    expect(history.current()?.placeKey).toBe('chat:none');
    const before = lengthOf(history);
    activateTool('taxonomy', 'last', realDeps()); // the first click of the double-click
    activateTool('taxonomy', 'collection', realDeps()); // the double-click
    expect(history.current()?.path).toBe('/taxonomy/acc');
    expect(useTaxonomyStore.getState().selectedNodeId).toBeNull();
    expect(lengthOf(history)).toBe(before + 1);
    history.back();
    expect(history.current()?.placeKey).toBe('chat:none');
  });
});
