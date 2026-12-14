// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2137: a click on a Featured debate card (Home) goes to /debate/:id?community=1&from=home through goToPath. The debate must be
// the entry the history ends on, not the Debate library. Real stores, real route restore, real nav subscriber.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setActiveDebateId: () => {},
  api: new Proxy({}, { get: () => () => Promise.resolve(undefined) }),
}));

import { MemoryHistory } from './navHistory';
import { installNavSubscriber } from './subscriber';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { goToPath } from './restore';
import { setRestoringFlag, expectReplace } from './subscriber';
import { __resetToolMemoryForTest, recordPlace } from './toolMemory';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { useDebateStore } from '../hooks/useDebateStore';
import { useChatStore } from '../hooks/useChatStore';
import { useOpEdStore } from '../hooks/useOpEdStore';
import { useInquiryStore } from '../hooks/useInquiryStore';
import { useCommunityStore } from '../hooks/useCommunityStore';

let history: MemoryHistory;
let stop: () => void;
const tick = () => new Promise<void>(r => setTimeout(r, 0));

beforeEach(() => {
  expectReplace(null);
  __resetToolMemoryForTest();
  useChatStore.setState({ activeChatId: null, activeChat: null, activeCommunityChat: null });
  useDebateStore.setState({ activeDebateId: null, activeDebate: null, activeCommunityDebate: null } as never);
  useTaxonomyStore.setState({ activeTab: 'rosetta-stone', selectedNodeId: null } as never);
  history = new MemoryHistory();
  history.subscribe(e => recordPlace(e));
  history.push({ path: '/', placeKey: 'rosetta-stone:none', label: 'Home' });
  stop = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: useTaxonomyStore, debate: useDebateStore, chat: useChatStore, opEd: useOpEdStore, inquiry: useInquiryStore }, history, (path) => goToPath(BUILTIN_AI_CONTEXT, path));
});
afterEach(() => { stop(); vi.restoreAllMocks(); });

describe('a click on a Featured debate card on Home (t/2137)', () => {
  it('opens the community debate and the history ends on it, not on the library', async () => {
    useCommunityStore.setState({
      fetchDebates: async () => { await tick(); useCommunityStore.setState({ debates: [{ id: 'c1', title: 'Legal personhood' }] } as never); },
    } as never);
    // DebateTab's part: pendingOpenCommunityId opens the debate and mirrors it as activeCommunityDebate.
    useDebateStore.setState({
      requestOpenCommunity: (id: string) => { void tick().then(() => useDebateStore.setState({ activeCommunityDebate: { id, title: 'Legal personhood' } } as never)); },
    } as never);
    goToPath(BUILTIN_AI_CONTEXT, '/debate/c1?community=1&from=home');
    for (let i = 0; i < 5; i++) await tick();
    expect(history.current()?.placeKey).toBe('debate:c1');
    // One click is ONE Back step: the interim /debate entry the tab switch records is replaced by the debate's arrival.
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'debate:c1']);
    history.back();
    expect(history.current()?.placeKey).toBe('rosetta-stone');
  });

  it('a debate that is not in the community list falls back to the library: [Home, library], nothing stale left expected', async () => {
    useCommunityStore.setState({ fetchDebates: async () => { await tick(); useCommunityStore.setState({ debates: [] } as never); } } as never);
    goToPath(BUILTIN_AI_CONTEXT, '/debate/gone?community=1&from=home');
    for (let i = 0; i < 5; i++) await tick();
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'debate:none']);
    // A later, unrelated arrival of the same tool is a push (the expectation was dropped), not a replace of the library entry.
    useDebateStore.setState({ activeCommunityDebate: { id: 'c2', title: 'Other' } } as never);
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'debate:none', 'debate:c2']);
  });

  it('sameToolOnly: a debate that arrives while the current entry is another tool entry is a push, not a replace of that entry', async () => {
    // No interim entry is recorded (the restoring flag holds the subscriber back while the route restores), so the current entry is still Home's.
    useCommunityStore.setState({ fetchDebates: async () => { await tick(); useCommunityStore.setState({ debates: [{ id: 'c1', title: 'Legal personhood' }] } as never); } } as never);
    useDebateStore.setState({
      requestOpenCommunity: (id: string) => { void tick().then(() => useDebateStore.setState({ activeCommunityDebate: { id, title: 'Legal personhood' } } as never)); },
    } as never);
    setRestoringFlag(true);
    try { goToPath(BUILTIN_AI_CONTEXT, '/debate/c1?community=1'); } finally { setRestoringFlag(false); }
    for (let i = 0; i < 5; i++) await tick();
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'debate:c1']);
  });

  it('a collection route leaves no expectation behind: a later arrival at the same collection is a push', async () => {
    goToPath(BUILTIN_AI_CONTEXT, '/debate');
    useDebateStore.setState({ activeCommunityDebate: { id: 'c1', title: 'Legal personhood' } } as never); // the user opens a debate in the library
    useDebateStore.setState({ activeCommunityDebate: null } as never); // and goes back up to the library
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'debate:none', 'debate:c1', 'debate:none']);
  });
});
