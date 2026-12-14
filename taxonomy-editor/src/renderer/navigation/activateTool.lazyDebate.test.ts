// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2046: ONE rail click that returns to a remembered, lazily loading DEBATE from another tool is ONE history entry and Back
// returns to the tool the user came from. The route restore switches to the Debate tab first (the interim place is the Debate
// library), the debate arrives later; that arrival must replace the interim entry. Real stores, real route restores, real nav
// subscriber, real expectReplace (activateTool.history.test.ts stubs `expect`, which is what hid this).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setActiveDebateId: () => {},
  api: new Proxy({}, { get: () => () => Promise.resolve(undefined) }),
}));

import { MemoryHistory } from './navHistory';
import { installNavSubscriber } from './subscriber';
import { activateTool, __resetActivationForTest } from './activateTool';
import { expectReplace } from './index';
import { placeOf, type AppState } from './placeOf';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { goToPath } from './restore';
import { __resetToolMemoryForTest, recordPlace } from './toolMemory';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { useDebateStore } from '../hooks/useDebateStore';
import { useChatStore } from '../hooks/useChatStore';
import { useOpEdStore } from '../hooks/useOpEdStore';
import { useInquiryStore } from '../hooks/useInquiryStore';
import { useCommunityStore } from '../hooks/useCommunityStore';
import type { NavHistory } from './types';

let history: MemoryHistory;
let stop: () => void;

const debateData = (id: string) => ({ id, topic: { original: 'Pause', final: 'Pause on frontier AI' } }) as never;
const tick = () => new Promise<void>(r => setTimeout(r, 0));

function readAppStateForTest(): AppState {
  const taxonomyStore = useTaxonomyStore.getState();
  return { taxonomyStore, debateStore: useDebateStore.getState(), chatStore: useChatStore.getState(), opEdStore: useOpEdStore.getState(), inquiryStore: useInquiryStore.getState(), activeTab: taxonomyStore.activeTab };
}

const realDeps = () => ({
  history: history as Pick<NavHistory, 'current'>,
  topic: BUILTIN_AI_CONTEXT,
  goTo: (path: string) => goToPath(BUILTIN_AI_CONTEXT, path),
  setTab: (tab: Parameters<ReturnType<typeof useTaxonomyStore.getState>['setActiveTab']>[0]) => useTaxonomyStore.getState().setActiveTab(tab),
  placeKeyIfActive: (tab: never) => placeOf(BUILTIN_AI_CONTEXT, { ...readAppStateForTest(), activeTab: tab }).placeKey,
  expect: expectReplace,
  now: () => Date.now(),
  scrollTop: () => 0,
  restoreScroll: () => {},
});

/** The user left debate `id` (remembered by the tool memory) for Taxonomy: the Debate store is empty, Taxonomy is on screen. */
function userOnTaxonomyRememberingDebate(id: string, path: string): void {
  recordPlace({ path, placeKey: `debate:${id}`, label: 'Debate: Pause' });
  useDebateStore.setState({ activeDebateId: null, activeDebate: null });
  useTaxonomyStore.setState({ activeTab: 'accelerationist', selectedNodeId: null } as never);
  history = new MemoryHistory();
  history.subscribe(e => recordPlace(e));
  history.push({ path: '/taxonomy/acc', placeKey: 'taxonomy:none', label: 'Taxonomy' });
  stop = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: useTaxonomyStore, debate: useDebateStore, chat: useChatStore, opEd: useOpEdStore, inquiry: useInquiryStore }, history, (path) => goToPath(BUILTIN_AI_CONTEXT, path));
}

beforeEach(() => {
  __resetToolMemoryForTest();
  __resetActivationForTest();
  useChatStore.setState({ activeChatId: null, activeChat: null, activeCommunityChat: null });
  stop = () => {};
});
afterEach(() => { stop(); vi.restoreAllMocks(); });

describe('a rail click back to a remembered, lazily loading debate (t/2046)', () => {
  it('My debate (loadDebate resolves later): +1 entry, the debate replaces the interim /debate entry, Back returns to Taxonomy', async () => {
    userOnTaxonomyRememberingDebate('d1', '/debate/d1');
    useDebateStore.setState({
      loadDebate: async (id: string) => { await tick(); useDebateStore.setState({ activeDebateId: id, activeDebate: debateData(id) }); },
    } as never);
    const before = history.entries().length;
    activateTool('debate', 'last', realDeps());
    await tick(); await tick();
    expect(history.current()?.placeKey).toBe('debate:d1');
    expect(history.entries().length).toBe(before + 1);
    history.back();
    expect(history.current()?.placeKey).toBe('taxonomy:none');
  });

  it('community debate (fetchDebates then requestOpenCommunity open it later): +1 entry, Back returns to Taxonomy', async () => {
    userOnTaxonomyRememberingDebate('c1', '/debate/c1?community=1');
    useCommunityStore.setState({
      fetchDebates: async () => { await tick(); useCommunityStore.setState({ debates: [{ id: 'c1' }] } as never); },
    } as never);
    useDebateStore.setState({
      requestOpenCommunity: (id: string) => { void tick().then(() => useDebateStore.setState({ activeDebateId: id, activeDebate: debateData(id) })); },
    } as never);
    const before = history.entries().length;
    activateTool('debate', 'last', realDeps());
    for (let i = 0; i < 4; i++) await tick();
    expect(history.current()?.placeKey).toBe('debate:c1');
    expect(history.entries().length).toBe(before + 1);
    history.back();
    expect(history.current()?.placeKey).toBe('taxonomy:none');
  });
});
