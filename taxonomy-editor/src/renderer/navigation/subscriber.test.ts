// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { carryView, installNavSubscriber, setRestoringFlag, expectReplace, replaceView, resyncToState, type NavStores, type SubscribableStore } from './subscriber';
import { MemoryHistory } from './navHistory';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import type { TaxonomyStore } from '../hooks/useTaxonomyStore';
import { goToPath } from './restore';

// Mocks mirror Zustand's plain subscribe(listener) — the only form these stores support
// (none is created with subscribeWithSelector). A mock with a (selector, listener) signature
// let a dead subscriber pass these tests before (t/4640, #4196).
type MockStore<S> = SubscribableStore<S> & { state: S; notify: () => void };

function mockStore<S>(initial: S): MockStore<S> {
  const listeners = new Set<(state: S, prev: S) => void>();
  const store: MockStore<S> = {
    state: initial,
    getState: () => store.state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    notify: () => listeners.forEach(l => l(store.state, store.state)),
  };
  return store;
}

type ChatState = NonNullable<NavStores['chat']> extends SubscribableStore<infer S> ? S : never;

describe('installNavSubscriber blockers', () => {
  let history: MemoryHistory;
  let taxonomy: MockStore<TaxonomyStore>;
  let chat: MockStore<ChatState>;

  beforeEach(() => {
    history = new MemoryHistory();
    taxonomy = mockStore({ activeTab: 'rosetta-stone', selectedNodeId: null } as unknown as TaxonomyStore);
    chat = mockStore({ activeChat: null } as unknown as ChatState);
  });

  it('blocker 3: boot creates exactly one entry via replace (no-trap rule)', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history);
    expect(history.current()?.placeKey).toBe('rosetta-stone');
    expect(history.canGoBack()).toBe(false);
    expect(history.canGoForward()).toBe(false);
  });

  it('blocker 2: handles async restore without re-growing stack', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history);

    // User navigates to Chat, then Op-Eds
    taxonomy.state.activeTab = 'chat' as TaxonomyStore['activeTab'];
    taxonomy.notify();
    taxonomy.state.activeTab = 'opeds' as TaxonomyStore['activeTab'];
    taxonomy.notify();

    // User clicks back (popstate) — history.current() is now chat
    history.back();

    // Async restore: isRestoring is set, store changes fire, then clears
    setRestoringFlag(true);
    taxonomy.state.activeTab = 'chat' as TaxonomyStore['activeTab'];
    taxonomy.notify();
    setRestoringFlag(false);

    // After restore, an async chat open fires in the CHAT store (different placeKey).
    // Compares against navHistory.current() = chat, not a stale previousPlace.
    chat.state = { ...chat.state, activeChat: { id: 'conv-1', topic: 'A chat' } } as unknown as ChatState;
    chat.notify();

    // Pushed once for the async open, not for the restore
    expect(history.current()?.placeKey).toBe('chat:conv-1');
    expect(history.canGoBack()).toBe(true);
    expect(history.canGoForward()).toBe(false);
  });

  it('a change in a tool store (not the taxonomy store) pushes a new place', () => {
    taxonomy.state.activeTab = 'chat' as TaxonomyStore['activeTab'];
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history);
    expect(history.current()?.placeKey).toBe('chat:none');

    chat.state = { ...chat.state, activeChat: { id: 'conv-9', topic: 'Opened' } } as unknown as ChatState;
    chat.notify();

    expect(history.current()?.placeKey).toBe('chat:conv-9');
    expect(history.current()?.label).toBe('Chat: Opened');
    expect(history.canGoBack()).toBe(true);
  });

  it('AC2: a POV tab switch on the same selected node replaces, adding no new history entry', () => {
    taxonomy.state = { ...taxonomy.state, activeTab: 'accelerationist', selectedNodeId: 'node-1' } as unknown as TaxonomyStore;
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history);
    expect(history.entries()).toHaveLength(1);
    expect(history.current()?.placeKey).toBe('taxonomy:node-1');

    // Same node, different POV tab — placeOf() keys taxonomy places off the node id, not the
    // POV tab, so this must replace (same entry count), not push (t/4640 AC2).
    taxonomy.state = { ...taxonomy.state, activeTab: 'safetyist' } as unknown as TaxonomyStore;
    taxonomy.notify();

    expect(history.entries()).toHaveLength(1);
    expect(history.current()?.path).toBe('/taxonomy/saf?node=node-1');
    expect(history.canGoBack()).toBe(false);
  });

  it('the returned function unsubscribes from every store', () => {
    const unsubscribe = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history);
    unsubscribe();
    taxonomy.state.activeTab = 'opeds' as TaxonomyStore['activeTab'];
    taxonomy.notify();
    chat.notify();
    expect(history.current()?.placeKey).toBe('rosetta-stone');
    expect(history.canGoBack()).toBe(false);
  });
});

describe('installNavSubscriber real store integration (t/4640 AC7)', () => {
  let unsubscribe: (() => void) | undefined;

  afterEach(() => {
    unsubscribe?.();
    unsubscribe = undefined;
  });

  it('setActiveTab pushes history entries through the real store', () => {
    useTaxonomyStore.getState().setActiveTab('rosetta-stone');
    const history = new MemoryHistory();
    unsubscribe = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: useTaxonomyStore }, history);

    // Boot replaces, never pushes
    expect(history.canGoBack()).toBe(false);
    expect(history.canGoForward()).toBe(false);

    useTaxonomyStore.getState().setActiveTab('chat');
    expect(history.current()?.placeKey).toBe('chat:none');
    expect(history.canGoBack()).toBe(true);

    useTaxonomyStore.getState().setActiveTab('opeds');
    expect(history.current()?.placeKey).toBe('opeds:none');

    history.back();
    expect(history.current()?.placeKey).toBe('chat:none');
    expect(history.canGoBack()).toBe(true);
    expect(history.canGoForward()).toBe(true);
  });

  it('t/1852: a click on the current crumb own href (goToPath to the place we are on) adds no history entry', () => {
    useTaxonomyStore.getState().setActiveTab('rosetta-stone');
    const history = new MemoryHistory();
    unsubscribe = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: useTaxonomyStore }, history);

    goToPath(BUILTIN_AI_CONTEXT, '/taxonomy/skp');
    expect(history.current()?.placeKey).toBe('taxonomy:none');
    const before = history.entries().length;
    const at = history.index();

    goToPath(BUILTIN_AI_CONTEXT, '/taxonomy/skp');
    goToPath(BUILTIN_AI_CONTEXT, '/taxonomy/skp');
    expect(history.entries().length).toBe(before);
    expect(history.index()).toBe(at);
  });
});

describe('history → state and automatic places (t/4640#40 items 5 and 6)', () => {
  let history: MemoryHistory;
  let taxonomy: MockStore<TaxonomyStore>;
  let chat: MockStore<ChatState>;
  let restored: string[];
  /** A fake restorePath: records the path and applies the tab the way a route's restore() would. */
  let restorePath: (path: string) => void;

  const setTab = (tab: string) => {
    taxonomy.state = { ...taxonomy.state, activeTab: tab } as unknown as TaxonomyStore;
    taxonomy.notify();
  };
  const openChat = (id: string, topic = 'A chat') => {
    chat.state = { ...chat.state, activeChat: { id, topic } } as unknown as ChatState;
    chat.notify();
  };

  beforeEach(() => {
    expectReplace(null);
    history = new MemoryHistory();
    taxonomy = mockStore({ activeTab: 'rosetta-stone', selectedNodeId: null } as unknown as TaxonomyStore);
    chat = mockStore({ activeChat: null } as unknown as ChatState);
    restored = [];
    // Mirrors the real restorePath: apply the sync half under the restoring flag (an item route
    // clears the open item and loads it async), then register the place it will reach.
    restorePath = (path) => {
      restored.push(path);
      setRestoringFlag(true);
      const [, tab, itemId] = path.split('/');
      taxonomy.state = { ...taxonomy.state, activeTab: tab || 'rosetta-stone' } as unknown as TaxonomyStore;
      chat.state = { ...chat.state, activeChat: null } as unknown as ChatState;
      taxonomy.notify();
      setRestoringFlag(false);
      expectReplace(tab ? `${tab}:${itemId ?? 'none'}` : 'rosetta-stone');
    };
  });

  it('Back restores the previous place; the subscriber\'s own pushes restore nothing', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    setTab('debate');
    expect(restored).toEqual([]);

    history.back();
    expect(restored).toEqual(['/chat']);
    expect(taxonomy.state.activeTab).toBe('chat');
    // The restore itself added no entry: Forward still leads to Debate.
    expect(history.entries()).toHaveLength(3);
    expect(history.peekForward()?.placeKey).toBe('debate:none');
  });

  it('AC1: Back ×3 walks every place in order — the view follows the URL each step', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    setTab('debate');
    setTab('accelerationist');

    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      history.back();
      seen.push(taxonomy.state.activeTab);
    }
    expect(seen).toEqual(['debate', 'chat', 'rosetta-stone']);
    expect(history.canGoBack()).toBe(false);
  });

  it('AC2: the Chat tab\'s auto-open replaces — one Back step for "open Chat", not two', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    expectReplace('chat:c-newest');
    openChat('c-newest');

    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'chat:c-newest']);
  });

  it('AC2: Taxonomy\'s auto-select replaces; a user\'s own node click still pushes', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('accelerationist');
    expectReplace('taxonomy:n-1');
    taxonomy.state = { ...taxonomy.state, selectedNodeId: 'n-1' } as unknown as TaxonomyStore;
    taxonomy.notify();
    expect(history.entries()).toHaveLength(2);

    taxonomy.state = { ...taxonomy.state, selectedNodeId: 'n-2' } as unknown as TaxonomyStore;
    taxonomy.notify();
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'taxonomy:n-1', 'taxonomy:n-2']);
  });

  it('an expectation the user overtakes is dropped — it can\'t turn a later real open into a replace', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    expectReplace('chat:c-1');
    setTab('debate'); // user moves on before c-1 arrives
    setTab('chat');
    openChat('c-1'); // now a real user open
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'chat:none', 'debate:none', 'chat:none', 'chat:c-1']);
  });

  it('a restored item\'s async arrival replaces the restored entry, and its title updates the label', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    openChat('c-1', 'First');
    setTab('debate');

    history.back(); // to chat:c-1 — the fake restore leaves the chat unloaded (chat:none)
    expect(history.current()?.placeKey).toBe('chat:c-1');
    openChat('c-1', 'First (renamed)'); // the load lands

    expect(history.entries()).toHaveLength(4);
    expect(history.current()?.placeKey).toBe('chat:c-1');
    expect(history.current()?.label).toBe('Chat: First (renamed)');
    expect(history.canGoForward()).toBe(true);
  });

  it('Electron AC4 walk: a store change while a restored chat loads neither pushes nor drops Forward', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    openChat('c-1', 'First');
    setTab('debate');

    history.back(); // to chat:c-1 — the restore clears the chat and starts loading it
    chat.notify(); // e.g. chatLoading flips while the load is in flight: placeOf says chat:none
    taxonomy.notify();

    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'chat:none', 'chat:c-1', 'debate:none']);
    expect(history.current()?.placeKey).toBe('chat:c-1');
    expect(history.peekForward()?.placeKey).toBe('debate:none');

    openChat('c-1', 'First'); // the load lands
    expect(history.entries()).toHaveLength(4);
    expect(history.peekForward()?.placeKey).toBe('debate:none');
  });

  it('a restore that lands synchronously leaves no expectation behind to swallow the next click', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    setTab('debate');
    history.back(); // to /chat — the library is reached inside the restore itself

    openChat('c-7'); // the user's own open, same tool
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'chat:none', 'chat:c-7']);
  });

  it('resyncToState: a restored item that failed to load becomes the library entry, no new step', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    openChat('c-gone');
    setTab('debate');
    history.back(); // to chat:c-gone, which will fail to load

    resyncToState();

    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'chat:none', 'chat:none', 'debate:none']);
    expect(history.current()).toMatchObject({ path: '/chat', placeKey: 'chat:none' });
    expect(history.peekForward()?.placeKey).toBe('debate:none');

    openChat('c-8'); // and the next same-tool open is a normal push again
    expect(history.current()?.placeKey).toBe('chat:c-8');
    expect(history.entries()).toHaveLength(4);
  });

  it('a view query written by replaceView survives later changes in the same place', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    openChat('c-1');
    replaceView(history, '/chat/c-1?view=x', 'chat:c-1');
    chat.notify();
    expect(history.current()?.path).toBe('/chat/c-1?view=x');

    replaceView(history, '/chat/other', 'chat:c-9'); // not the current place → ignored
    expect(history.current()?.path).toBe('/chat/c-1?view=x');
  });

  it('a view query survives a store change in a community item whose place names ?community=1 (t/1767)', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    chat.state = { ...chat.state, activeCommunityChat: { id: 'c-1', title: 'A chat' } } as unknown as ChatState;
    chat.notify();
    expect(history.current()?.path).toBe('/chat/c-1?community=1');

    replaceView(history, '/chat/c-1?community=1&view=brief', 'chat:c-1');
    chat.notify(); // any store change in the same place
    expect(history.current()?.path).toBe('/chat/c-1?community=1&view=brief');

    setTab('debate');
    history.back();
    expect(history.current()?.path).toBe('/chat/c-1?community=1&view=brief');
  });

  // Mutation pin (Quality, t/1936): in samePath a query key the place names with a DIFFERENT value than the entry's is not the same path.
  it('an entry whose query differs from the own query of the place is replaced with the place path (t/1767)', () => {
    installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    setTab('chat');
    chat.state = { ...chat.state, activeCommunityChat: { id: 'c-1', title: 'A chat' } } as unknown as ChatState;
    chat.notify();
    expect(history.current()?.path).toBe('/chat/c-1?community=1');

    history.replace({ path: '/chat/c-1?community=0&view=brief', placeKey: 'chat:c-1', label: history.current()!.label });
    chat.notify();
    expect(history.current()?.path).toBe('/chat/c-1?community=1');
  });

  describe('a deep link opened with ?view= (t/1765, TL review of #6527)', () => {
    const openAt = (url: string) => window.history.replaceState(null, '', url);
    afterEach(() => openAt('/'));

    const boot = (url: string) => {
      openAt(url);
      history = new MemoryHistory();
      installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
    };
    /** What the route's restore does for a deep link: the item arrives later, and its place is the expected one. */
    const arrive = (id: string, community: boolean) => {
      setRestoringFlag(true);
      taxonomy.state = { ...taxonomy.state, activeTab: 'chat' } as unknown as TaxonomyStore;
      setRestoringFlag(false);
      expectReplace(`chat:${id}`);
      chat.state = (community
        ? { ...chat.state, activeCommunityChat: { id, title: 'A chat' } }
        : { ...chat.state, activeChat: { id, topic: 'A chat' } }) as unknown as ChatState;
      chat.notify();
    };

    it('plain: the boot write and the expected replace keep ?view=transcript', () => {
      boot('/chat/c-1?view=transcript');
      arrive('c-1', false);
      expect(history.current()?.path).toBe('/chat/c-1?view=transcript');
      expect(history.entries()).toHaveLength(1); // a replace, not a Back step
    });

    it('community: ?community=1 is its own query and ?view= rides beside it', () => {
      boot('/chat/c-1?community=1&view=transcript');
      arrive('c-1', true);
      expect(history.current()?.path).toBe('/chat/c-1?community=1&view=transcript');
      expect(history.entries()).toHaveLength(1);
    });

    it('carryView never overrides a view the path already names, a different place, or a missing source', () => {
      expect(carryView('/chat/c-1?view=brief', '/chat/c-1?view=transcript')).toBe('/chat/c-1?view=brief');
      expect(carryView('/chat/c-1', '/chat/c-2?view=transcript')).toBe('/chat/c-1');
      expect(carryView('/chat/c-1', null)).toBe('/chat/c-1');
      expect(carryView('/chat/c-1', '/chat/c-1')).toBe('/chat/c-1');
      expect(carryView('/chat/c-1?community=1', '/chat/c-1?view=transcript')).toBe('/chat/c-1?community=1&view=transcript');
    });

    it('the boot entry itself is the place path alone, without the opening URL view', () => {
      boot('/chat/c-1?view=transcript');
      expect(history.current()?.path).not.toContain('view=');
    });

    it('the opening URL is forgotten after the first place write: a later expected replace to the same path gains no view', () => {
      boot('/chat/c-1?view=transcript');
      arrive('c-1', false);
      expect(history.current()?.path).toBe('/chat/c-1?view=transcript');
      openChat('c-2'); // a user push: the opening URL has had its turn
      expectReplace('chat:c-1');
      openChat('c-1');
      expect(history.current()?.path).toBe('/chat/c-1');
    });

    it('an existing history entry wins over window.location as the opening URL', () => {
      openAt('/'); // the address bar says nothing
      history = new MemoryHistory();
      history.replace({ path: '/chat/c-1?view=transcript', placeKey: 'chat:c-1', label: 'Chat' });
      installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy, chat }, history, restorePath);
      arrive('c-1', false);
      expect(history.current()?.path).toBe('/chat/c-1?view=transcript');
    });

    it('a link with no view, and a link to another place, gain none', () => {
      boot('/chat/c-1');
      arrive('c-1', false);
      expect(history.current()?.path).toBe('/chat/c-1');
      boot('/chat/c-9?view=transcript');
      arrive('c-1', false);
      expect(history.current()?.path).toBe('/chat/c-1');
    });
  });
});
