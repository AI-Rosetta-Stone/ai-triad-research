// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// In-app deep-linkable URL registry (t/3486, TL-approved shape at t/3486#2). ONE
// registry module — each entry pairs a path pattern with a restore() that seeds
// store state from a matched URL. Every place placeOf() can produce has a route here
// (t/4640 spec table), so Back/Forward/Recent, Reload and a pasted URL all restore
// through the same entry. Components never call pushState themselves: the nav
// subscriber records places, and replaceView() records view changes.
//
// Deliberately NOT a router library: the hard problem is URL<->Zustand-state sync
// at boot, which a library doesn't solve for us.

import { BUILTIN_AI_CONTEXT, type TopicContext } from '@lib/topic/browser';
import type { TabId } from '../types/taxonomy';
import { tabOfPrefix, isCampTab } from '../navigation/campTabs';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { useOpEdStore } from '../hooks/useOpEdStore';
import { useDebateStore } from '../hooks/useDebateStore';
import { useChatStore } from '../hooks/useChatStore';
import { useCommunityStore } from '../hooks/useCommunityStore';
import { useInquiryStore } from '../hooks/useInquiryStore';
import { markOpenedFromHome } from '../components/homeReplay';
import { postNavNotice } from '../navigation/navNotice';
import { resyncToState } from '../navigation/subscriber';
import { recordNav } from '../navigation/navRecord';
import { takeMemoryReturnNotice, type ToolId } from '../navigation/toolMemory';
import { allPovNodes, type PovKey } from '../hooks/useTaxonomyStore/superseded';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export interface AppRoute {
  /** Unique id for logging/debugging — not part of the URL. */
  id: string;
  /** Parse a pathname into named params, or null if this route doesn't match. */
  match(pathname: string, topic?: TopicContext): Record<string, string> | null;
  /**
   * The placeKey placeOf() yields once restore() has fully applied (t/4640). An async
   * open (loading a chat, a debate) lands after restore() returns; the subscriber uses
   * this to record that arrival as a replace of the restored entry, not a new Back step.
   */
  placeKey(params: Record<string, string>, query: URLSearchParams): string;
  /** Seed store state from matched params + query string. Called at boot and on every history move. */
  restore(params: Record<string, string>, query: URLSearchParams, topic: TopicContext): void;
}

const taxonomy = () => useTaxonomyStore.getState();

// t/4640 AC3: an item URL whose item is gone (deleted, or never this user's) lands on the tool's
// library with a notice, never a blank page and never silently. The library itself shows no
// load error on desktop, so the route says it.
const NOT_FOUND = {
  chat: 'That chat couldn’t be found. It may have been deleted.',
  debate: 'That debate couldn’t be found. It may have been deleted.',
  node: 'That node couldn’t be found. It may have been removed or renamed.',
} as const;

const CAMP_LOAD_TIMEOUT_MS = 60_000;

/**
 * Run `check` once the camp's file is in the store. A pasted /taxonomy/:pov?node= restores at
 * boot, before loadAll has fetched the taxonomy, so whether the node exists can't be known yet.
 * Always deferred, so `check` never runs inside restorePath's restoring window.
 */
function whenCampLoaded(tab: TabId, check: () => void): void {
  const loaded = () => (taxonomy() as unknown as Record<string, unknown>)[tab] != null;
  setTimeout(() => {
    if (loaded()) { check(); return; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useTaxonomyStore.subscribe(() => {
      if (!loaded()) return;
      clearTimeout(timer);
      unsubscribe();
      check();
    });
    timer = setTimeout(() => {
      unsubscribe();
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'navigation', level: 'warn',
        message: `appRoutes: ${tab} taxonomy not loaded after ${CAMP_LOAD_TIMEOUT_MS}ms — skipped the restored node's existence check`,
      });
    }, CAMP_LOAD_TIMEOUT_MS);
  }, 0);
}

/** Live or superseded — a superseded node still opens (with its banner), so it isn't "not found". */
function nodeExists(tab: TabId, id: string): boolean {
  const state = taxonomy();
  if (tab === 'situations') return !!state.situations?.nodes.some(n => n.id === id);
  return allPovNodes(state, tab as PovKey).some(n => n.id === id);
}

/**
 * The restored item didn't load: point the current entry at the library the app is showing (no
 * new Back step) and say why. Only while the user is still on that tool — after they've moved
 * on, the entry and the notice would both be about somewhere they no longer are.
 */
function fallBackToLibrary(tab: TabId, itemId: string, text: string, topic?: TopicContext): void {
  if (taxonomy().activeTab !== tab) return;
  recordNav('nav.fallback', { tool: tab, itemId }, 'warn');
  resyncToState();
  // t/1936: a return through a tool's remembered state says the spec's line ("That debate is no longer available. Showing your list."); a deep link keeps its own.
  postNavNotice(takeMemoryReturnNotice(toolOfTab(tab, topic)) ?? text);
}

/** The rail tool a tab belongs to (the perspectives and Situations are the Taxonomy tool); null for a tab outside the six tools. */
function toolOfTab(tab: TabId, topic?: TopicContext): ToolId | null {
  if (tab === 'debate' || tab === 'chat' || tab === 'opeds' || tab === 'inquiry' || tab === 'rosetta-stone') return tab;
  // t/2713: the camps are the topic's own (its keys), not the AI topic's three names.
  return tab === 'situations' || (topic !== undefined && isCampTab(topic, tab)) ? 'taxonomy' : null;
}

/** `/a/b/` → `/a/b`; `/` stays `/`. Routes compare plain strings — no regex built from input. */
function trimSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

/** A route for an exact path with no params (`/` for the landing page). */
function exactRoute(id: string, path: string, placeKey: string, restore: () => void): AppRoute {
  const target = path || '/';
  return {
    id,
    match: (pathname) => (trimSlash(pathname || '/') === target ? {} : null),
    placeKey: () => placeKey,
    restore,
  };
}

/** A route for `/<prefix>/:id`. */
function itemRoute(id: string, prefix: string, param: string, placeKeyPrefix: string, restore: (itemId: string, query: URLSearchParams) => void): AppRoute {
  const head = `/${prefix}/`;
  return {
    id,
    match(pathname) {
      const p = trimSlash(pathname);
      if (!p.startsWith(head)) return null;
      const rest = p.slice(head.length);
      return rest && !rest.includes('/') ? { [param]: decodeURIComponent(rest) } : null;
    },
    placeKey: (params) => `${placeKeyPrefix}:${params[param]}`,
    restore: (params, query) => restore(params[param], query),
  };
}

export const ROOT_ROUTE = exactRoute('rosetta-stone', '', 'rosetta-stone', () => taxonomy().setActiveTab('rosetta-stone'));

// ── Chat ──
export const CHAT_ROUTE = exactRoute('chat', '/chat', 'chat:none', () => {
  // t/1936: clear the open chat BEFORE switching tabs: switching first made the nav subscriber record the previous chat as a transitional place (a second Back step).
  useChatStore.setState({ activeChatId: null, activeChat: null, activeCommunityChat: null });
  taxonomy().setActiveTab('chat');
});
/** `/chat/:chatId?community=1` — t/4888: a community chat shares the My item's URL shape,
 *  distinguished by the query param, matching TAXONOMY_ROUTE/CONFLICTS_ROUTE's existing pattern.
 *  There's no single-item fetch for a community chat, so this loads the community list (usually
 *  already cached from the tab's own mount) and looks the id up in it. */
export const CHAT_ITEM_ROUTE = itemRoute('chat-item', 'chat', 'chatId', 'chat', (chatId, query) => {
  taxonomy().setActiveTab('chat');
  // Clear first: a failed load must fall back to the library, not leave the previous chat
  // showing under this chat's URL.
  useChatStore.setState({ activeChatId: null, activeChat: null, activeCommunityChat: null });
  if (query.get('community') === '1') {
    void useCommunityStore.getState().fetchChats().then(() => {
      const cc = useCommunityStore.getState().chats.find(c => c.id === chatId);
      if (cc) useChatStore.getState().setActiveCommunityChat(cc);
      else fallBackToLibrary('chat', chatId, NOT_FOUND.chat);
    });
    return;
  }
  void useChatStore.getState().loadChat(chatId).then(() => {
    if (useChatStore.getState().activeChatId !== chatId) fallBackToLibrary('chat', chatId, NOT_FOUND.chat);
  });
});

// ── Debate ──
/** `/debate` — the Debate library. */
export const DEBATE_ROUTE = exactRoute('debate', '/debate', 'debate:none', () => {
  // t/1936: close the open debate BEFORE switching tabs (see CHAT_ROUTE): no transitional instance place, one history entry.
  if (useDebateStore.getState().activeDebate) useDebateStore.getState().closeDebate();
  taxonomy().setActiveTab('debate');
  // t/4888 (Design review, prod regression): a Community selection lives in DebateTab's own
  // local state, mirrored (not owned) by activeCommunityDebate here — this route can't clear
  // that local state directly, so it asks DebateTab to, via a one-shot signal (see
  // sessionSlice.ts's closeCommunityDebateSignal doc). Unconditional, same as Chat's
  // activeCommunityChat: null above: going up must end a Community view too, not only a My one.
  useDebateStore.getState().requestCloseCommunityDebate();
});
/** `/debate/:debateId?community=1` — t/4888: a community debate shares the My item's URL shape,
 *  distinguished by the query param, mirroring CHAT_ITEM_ROUTE exactly (including resolving
 *  against the community store itself, not DebateTab — the route can't reach that component's
 *  local state to open it, only ask it to via requestOpenCommunity; see sessionSlice.ts). */
export const DEBATE_ITEM_ROUTE = itemRoute('debate-item', 'debate', 'debateId', 'debate', (debateId, query) => {
  taxonomy().setActiveTab('debate');
  // Clear first, as for chat: otherwise the previously open debate shows under this URL until
  // the load lands, and the nav subscriber records it as a new place. Only the open-item fields
  // — closeDebate() would also log an abandon and reset a running debate's generation state.
  useDebateStore.setState({ activeDebateId: null, activeDebate: null });
  // t/1192: ?from=home is rewritten away once the debate opens, before the example bar reads window.location, and an
  // anonymous visitor's click can reload the page; remember it here, at restore, while the query is still in hand.
  // t/1382: the desktop's Home link opens a local debate (no community=1), so the flag is read for both kinds.
  if (query.get('from') === 'home') markOpenedFromHome();
  if (query.get('community') === '1') {
    void useCommunityStore.getState().fetchDebates().then(() => {
      const cd = useCommunityStore.getState().debates.find(d => d.id === debateId);
      if (cd) useDebateStore.getState().requestOpenCommunity(cd.id);
      else fallBackToLibrary('debate', debateId, NOT_FOUND.debate);
    });
    return;
  }
  void useDebateStore.getState().loadDebate(debateId).then(() => {
    if (useDebateStore.getState().activeDebateId !== debateId) fallBackToLibrary('debate', debateId, NOT_FOUND.debate);
  });
});

// ── Op-Ed Studies ──
export const OPEDS_ROUTE = exactRoute('opeds-library', '/opeds', 'opeds:none', () => {
  useOpEdStore.getState().selectSet(null); // t/1936: before the tab switch (see CHAT_ROUTE)
  taxonomy().setActiveTab('opeds');
});
/**
 * `/opeds/:setId?pov=acc|saf|skp` — the op-eds route. Restoring only opens
 * "my" sets for now (t/3486#4): the URL shape doesn't distinguish source yet, and
 * community op-ed addressing has its own id-mismatch history (t/3426). A community
 * deep link 404s into "not found" today — a deliberate MVP scope cut, not silent.
 */
export const OPED_ROUTE = itemRoute('opeds', 'opeds', 'setId', 'opeds', (setId, query) => {
  taxonomy().setActiveTab('opeds');
  useOpEdStore.getState().requestOpen(setId, query.get('pov') ?? undefined);
});

// ── Ask a Question ──
export const INQUIRY_ROUTE = exactRoute('inquiry', '/inquiry', 'inquiry:none', () => {
  useInquiryStore.getState().openList(); // t/1936: before the tab switch (see CHAT_ROUTE)
  taxonomy().setActiveTab('inquiry');
});
/** `/inquiry/:jobId?community=1` — t/4888: a community answer shares the My item's URL shape,
 *  distinguished by the query param, matching TAXONOMY_ROUTE/CONFLICTS_ROUTE's existing pattern. */
export const INQUIRY_ITEM_ROUTE = itemRoute('inquiry-item', 'inquiry', 'jobId', 'inquiry', (jobId, query) => {
  taxonomy().setActiveTab('inquiry');
  if (query.get('community') === '1') void useInquiryStore.getState().openCommunityResult(jobId);
  else void useInquiryStore.getState().openFromHistory(jobId);
});

// ── Taxonomy ──
// t/2713: the shape of a camp prefix; match() admits only the topic's own camp prefixes and its situations prefix (the built-in AI topic when no topic is passed).
const TAXONOMY_PATH_RE = /^\/taxonomy\/([a-z][a-z0-9]{1,15})\/?$/;

/** `/taxonomy/:pov?node=<id>` — a camp, optionally with a node selected. */
export const TAXONOMY_ROUTE: AppRoute = {
  id: 'taxonomy',
  match(pathname, topic = BUILTIN_AI_CONTEXT) {
    const m = pathname.match(TAXONOMY_PATH_RE);
    return m && tabOfPrefix(topic, m[1]) ? { pov: m[1] } : null;
  },
  placeKey: (_params, query) => `taxonomy:${query.get('node') ?? 'none'}`,
  restore(params, query, topic) {
    const tab = tabOfPrefix(topic, params.pov);
    if (!tab) {
      // The address pattern admits a prefix the topic has no camp for (t/2713: the pattern is topic-neutral): say so, never open a blank tab.
      getGlobalRecorder()?.record({ type: 'system.error', component: 'routing', level: 'warn', message: `taxonomy route: the topic has no camp with prefix "${params.pov}"` });
      return;
    }
    const node = query.get('node');
    if (!node) {
      // t/1936: a camp with no node is the collection: clear a leftover selection (before the tab switch, so the bar never records the node as a place).
      taxonomy().setSelectedNodeId(null);
      taxonomy().setActiveTab(tab);
      return;
    }
    taxonomy().navigateToNode(tab, node);
    // A stale node id (deleted, renamed, or from another dataset) would otherwise leave an empty
    // detail pane under a URL naming a node that isn't there (t/4640 AC3, staging sweep).
    whenCampLoaded(tab, () => {
      const state = taxonomy();
      if (state.activeTab !== tab || state.selectedNodeId !== node || nodeExists(tab, node)) return;
      state.setSelectedNodeId(null);
      fallBackToLibrary(tab, node, NOT_FOUND.node, topic);
    });
  },
};

/** `/conflicts?claim=<id>`. */
export const CONFLICTS_ROUTE: AppRoute = {
  id: 'conflicts',
  match: (pathname) => (/^\/conflicts\/?$/.test(pathname) ? {} : null),
  placeKey: (_params, query) => `conflicts:${query.get('claim') ?? 'none'}`,
  restore(_params, query) {
    const claim = query.get('claim');
    if (claim) taxonomy().navigateToConflict(claim);
    else taxonomy().setActiveTab('conflicts');
  },
};

// ── Single-place tabs ──
const tabRoute = (tab: TabId) => exactRoute(tab, `/${tab}`, `${tab}:none`, () => taxonomy().setActiveTab(tab));

export const APP_ROUTES: AppRoute[] = [
  ROOT_ROUTE,
  CHAT_ROUTE, CHAT_ITEM_ROUTE,
  DEBATE_ROUTE, DEBATE_ITEM_ROUTE,
  OPEDS_ROUTE, OPED_ROUTE,
  INQUIRY_ROUTE, INQUIRY_ITEM_ROUTE,
  TAXONOMY_ROUTE, CONFLICTS_ROUTE,
  tabRoute('cruxes'), tabRoute('summaries'), tabRoute('validation'), tabRoute('organizations'),
];

export function findRoute(url: string, topic?: TopicContext): { route: AppRoute; params: Record<string, string> } | null {
  // Strip query string before matching (e.g., /opeds/set-1?pov=acc → /opeds/set-1)
  const pathname = url.split('?')[0];
  for (const route of APP_ROUTES) {
    const params = route.match(pathname, topic);
    if (params) return { route, params };
  }
  return null;
}

/** Build the canonical URL for an open op-ed set + active camp tab. */
export function opedRoutePath(setId: string, pov?: string): string {
  const path = `/opeds/${encodeURIComponent(setId)}`;
  return pov ? `${path}?pov=${encodeURIComponent(pov)}` : path;
}
