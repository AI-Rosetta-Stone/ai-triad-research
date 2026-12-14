// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S1 (CI mutation gate survivors): restorePath and goToPath, pinned on their own: the unknown-path WARNs, the restoring flag
// that keeps a restore's synchronous store changes out of the history, the expectation that makes the async arrival a replace, and
// the nav.restore trace.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setActiveDebateId: () => {},
  api: new Proxy({}, { get: () => () => Promise.resolve(undefined) }),
}));

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '@lib/flight-recorder/index';
import { MemoryHistory } from './navHistory';
import { installNavSubscriber, getRestoringFlag as isRestoring } from './subscriber';
import { goToPath, restorePath } from './restore';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { useDebateStore } from '../hooks/useDebateStore';
import { useChatStore } from '../hooks/useChatStore';
import { useOpEdStore } from '../hooks/useOpEdStore';
import { useInquiryStore } from '../hooks/useInquiryStore';
import { useCommunityStore } from '../hooks/useCommunityStore';

const tick = () => new Promise<void>(r => setTimeout(r, 0));
let records: Array<Record<string, unknown>>;
let history: MemoryHistory;
let stop: () => void;

beforeEach(() => {
  records = [];
  setGlobalRecorder({ record: (e: Record<string, unknown>) => { records.push(e); } } as unknown as FlightRecorder);
  useDebateStore.setState({ activeDebateId: null, activeDebate: null, activeCommunityDebate: null } as never);
  useTaxonomyStore.setState({ activeTab: 'rosetta-stone', selectedNodeId: null } as never);
  history = new MemoryHistory();
  history.push({ path: '/', placeKey: 'rosetta-stone:none', label: 'Home' });
  stop = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: useTaxonomyStore, debate: useDebateStore, chat: useChatStore, opEd: useOpEdStore, inquiry: useInquiryStore }, history, (path) => restorePath(BUILTIN_AI_CONTEXT, path));
  records.length = 0;
});
afterEach(() => { stop(); clearGlobalRecorder(); });

describe('an unknown path', () => {
  it('restorePath warns and restores the landing page', () => {
    useTaxonomyStore.setState({ activeTab: 'chat' } as never);
    restorePath(BUILTIN_AI_CONTEXT, '/no/such/place');
    const warn = records.find(r => r.type === 'system.error');
    expect(warn).toEqual({ type: 'system.error', component: 'navigation', level: 'warn', message: 'restorePath: no route for "/no/such/place" — falling back to the landing page' });
    expect(useTaxonomyStore.getState().activeTab).toBe('rosetta-stone');
  });

  it('goToPath warns and ignores the click', () => {
    goToPath(BUILTIN_AI_CONTEXT, '/no/such/place');
    expect(records).toContainEqual({ type: 'system.error', component: 'navigation', level: 'warn', message: 'goToPath: no route for "/no/such/place" — ignoring the click' });
    expect(useTaxonomyStore.getState().activeTab).toBe('rosetta-stone');
  });
});

describe('restorePath on a known path', () => {
  it('holds the restoring flag only while the route restores, so its synchronous changes write no history entry', () => {
    let during: boolean | null = null;
    const unsub = useTaxonomyStore.subscribe(() => { during = isRestoring(); });
    restorePath(BUILTIN_AI_CONTEXT, '/chat');
    unsub();
    expect(during).toBe(true);
    expect(isRestoring()).toBe(false);
    expect(history.entries()).toHaveLength(1);
  });

  it('expects the async arrival to REPLACE the entry, and traces nav.restore with the route and place key', async () => {
    useCommunityStore.setState({ fetchDebates: async () => { await tick(); useCommunityStore.setState({ debates: [{ id: 'c1', title: 'T' }] } as never); } } as never);
    useDebateStore.setState({ requestOpenCommunity: (id: string) => { void tick().then(() => useDebateStore.setState({ activeCommunityDebate: { id, title: 'T' } } as never)); } } as never);
    restorePath(BUILTIN_AI_CONTEXT, '/debate/c1?community=1');
    for (let i = 0; i < 5; i++) await tick();
    expect(history.entries().map(e => e.placeKey)).toEqual(['debate:c1']);
    expect(records).toContainEqual({
      type: 'state.change', component: 'navigation', level: 'info', message: 'nav.restore',
      data: { path: '/debate/c1?community=1', routeId: 'debate-item', params: { debateId: 'c1' }, expectedPlaceKey: 'debate:c1', fellBack: false },
    });
  });
});
