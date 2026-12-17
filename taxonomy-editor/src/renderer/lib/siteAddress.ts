// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S1 (Phase 6, ADR-0004 section 5 rule 3): the one way the web client builds an address. One site hosts several topics; a topic other
// than the default is served under `/t/<id>/`, and the server (F2, t/2160) strips that prefix once. Nothing here is wired to a caller yet:
// S2 moves the bridge and the direct callers onto it, S3 the WebSocket and the worker. Until then the guard test only stops the number of
// addresses built outside this file from rising (siteAddress.guard.test.ts).
//
// Two functions, as Platform Architect ruled (t/2177#5):
//  - `siteAddress(topic, path, settings?)` is PURE and takes the topic as an argument.
//  - `pageTopic()` reads the page's topic from its own address ONCE, at first use, and keeps it: a topic switch is a full page load, so no
//    state from one topic survives into another.
//
// Rules the code carries:
//  - In the desktop build the topic is NEVER read from the address (a `file://` path can contain `/t/`; criterion 7). The build kind decides.
//  - A web address that starts `/t/` with an id that fails `isTopicId` throws an ActionableError; it never falls back to the default topic
//    (the server answers 404 there; the client refuses to guess).
//  - Which form of the default topic's address is canonical is ONE setting (`SiteAddressSettings.defaultTopicPrefixed`, today false: the
//    front page stays the AI topic, D-160 option 1), so a later decision is not a change in every caller (criterion 9).

import { ActionableError } from '@lib/debate/errors';
import { assertTopicId, isTopicId } from '@lib/topic/browser';

export type BuildKind = 'web' | 'desktop';

export interface SiteAddressSettings {
  /** The topic the site's unprefixed addresses belong to. Unknown until the client config says so (S4, t/2303): then no topic is treated as the default. */
  defaultTopicId?: string;
  /** True: the default topic's canonical address carries its prefix too (D-160 option 2). Today false (option 1). */
  defaultTopicPrefixed: boolean;
}

export const DEFAULT_SITE_ADDRESS_SETTINGS: SiteAddressSettings = { defaultTopicPrefixed: false };

const PREFIX = '/t/';

/** The topic named by a page's path, or null for a path with no topic prefix. Throws for a `/t/` path whose id is not a topic id. */
export function topicOfPath(pathname: string): string | null {
  if (!pathname.startsWith(PREFIX)) return null;
  const rest = pathname.slice(PREFIX.length);
  const slash = rest.indexOf('/');
  const id = slash < 0 ? rest : rest.slice(0, slash);
  if (!isTopicId(id as unknown)) {
    throw new ActionableError({
      goal: 'Find the topic of this page',
      problem: `the address starts with /t/ but "${id.slice(0, 60)}" is not a topic id`,
      location: 'renderer/lib/siteAddress.ts topicOfPath',
      nextSteps: ['Open the site from its home page; a topic address looks like /t/<topic-id>/.'],
      code: 'page_topic_invalid',
    });
  }
  return id;
}

/** The topic of the page at `pathname` for this build: always null in the desktop build (the address is never read), else `topicOfPath`. */
export function readPageTopic(pathname: string, build: BuildKind): string | null {
  return build === 'desktop' ? null : topicOfPath(pathname);
}

const buildKind = (): BuildKind => (import.meta.env.VITE_TARGET === 'web' ? 'web' : 'desktop');

let cached: { topic: string | null } | undefined;

/** The page's topic, read from the page's own address once and kept; null means the unprefixed (default) address. */
export function pageTopic(): string | null {
  if (!cached) cached = { topic: readPageTopic(typeof window === 'undefined' ? '/' : (window.location?.pathname ?? '/'), buildKind()) };
  return cached.topic;
}

/** Test hook. */
export function __resetPageTopicForTests(): void { cached = undefined; }

/** True when `topic` should be addressed with its prefix under these settings. */
function prefixed(topic: string | null, settings: SiteAddressSettings): topic is string {
  if (topic === null) return false;
  if (topic === settings.defaultTopicId && !settings.defaultTopicPrefixed) return false;
  return true;
}

/**
 * The address of `path` (which starts with a single '/', and is not already a topic address) for `topic`: the prefix for a topic that is not
 * the default's canonical form, else the path itself. `topic` is validated; a query string and fragment pass through unchanged.
 */
export function siteAddress(topic: string | null, path: string, settings: SiteAddressSettings = DEFAULT_SITE_ADDRESS_SETTINGS): string {
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith(PREFIX) || path === '/t') {
    throw new ActionableError({
      goal: 'Build a site address',
      problem: `the path must start with a single "/" and must not already name a topic (got ${JSON.stringify(path.slice(0, 60))})`,
      location: 'renderer/lib/siteAddress.ts siteAddress',
      nextSteps: ['Pass the path without the topic prefix; siteAddress adds it.'],
      code: 'site_address_path_invalid',
    });
  }
  if (topic === null) return path;
  assertTopicId(topic);
  return prefixed(topic, settings) ? `/t/${topic}${path}` : path;
}

/** t/2177 S2-4: `pathname` with this page's topic prefix removed (`/t/<topic>/share/x` -> `/share/x`, `/t/<topic>` -> `/`). A path with no prefix, or another topic's, is returned unchanged. */
export function stripTopicPrefix(pathname: string, topic: string | null): string {
  if (topic === null) return pathname;
  const own = `${PREFIX}${topic}`;
  if (pathname === own) return '/';
  return pathname.startsWith(`${own}/`) ? pathname.slice(own.length) : pathname;
}

/** t/2177 S2-4: the page's path as the app's routes see it (the prefix removed): the ONE reader of `location.pathname` for routing. The desktop build answers its own path unchanged. */
export function pagePath(): string {
  const raw = typeof window === 'undefined' ? '/' : (window.location?.pathname ?? '/');
  return buildKind() === 'desktop' ? raw : stripTopicPrefix(raw, pageTopic());
}

/** t/2177 S2-4: the address-bar form of a STORED history path. A stored path is unprefixed; one saved by an older build (a per-tab stack) may still carry this page's own prefix, which is removed first, because `pageAddress` refuses a path that names a topic. */
export function historyAddress(path: string): string {
  return pageAddress(stripTopicPrefix(path, pageTopic()));
}

/** t/2177 S2-3: the ABSOLUTE form of `pageAddress`, for a link that leaves the page (copied, shared, opened in a window). The one place the client reads `location.origin`. */
export function absolutePageAddress(path: string): string {
  return `${window.location.origin}${pageAddress(path)}`;
}

/** t/2177 S3-1: the WebSocket address of `path` (`/ws/events`): the page's scheme (wss on https) and host, then the topic-prefixed path. The server strips the prefix at the upgrade, so a socket opened under /t/<id>/ belongs to that topic. */
export function wsAddress(path: string): string {
  return `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}${pageAddress(path)}`;
}

/** The address of `path` for the topic this page was loaded under (t/2177 S2): what every renderer request is built with. A path that is not site-relative (an absolute URL) is returned unchanged. */
export function pageAddress(path: string): string {
  return path.startsWith('/') && !path.startsWith('//') ? siteAddress(pageTopic(), path) : path;
}
