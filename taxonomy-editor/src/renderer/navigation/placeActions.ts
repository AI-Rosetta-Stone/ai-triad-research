// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804 (docs/ux/debate-round2-breadcrumb-outline.md §2): what the two trailing icons of every breadcrumb do for a place. Pure: the share registry and the
// environment go in, an action (or the reason there is none) comes out. The icons are always shown; an action that cannot run is a `disabled` one that names why.
// Assumptions where the spec leaves the data to the code (listed in the t/1804 hand-off): only Home and the libraries are known to be open to a signed-out
// visitor, so the other tool pages say 'Only signed-in people can open this page.' rather than hand out an address that may not open.

import { canOpenInNewWindow, type ItemPlace, type ItemToolId } from './openInWindow';
import { getPlacePublisher, getShareProvider, type PlacePublisher, type ShareProvider } from './shareProvider';
import type { PlaceInfo } from './types';

export const REASON_WEB_ONLY = 'Public links are made in the web app.';
export const REASON_SIGN_IN_TO_SHARE = 'Sign in to share this.';
export const REASON_CHAT_NOT_SHAREABLE = 'Sharing chats is not available yet.';
export const REASON_PAGE_SIGNED_IN_ONLY = 'Only signed-in people can open this page.';
export const REASON_PAGE_OPENS_IN_MAIN = 'This page opens in the main window.';
const REASON_ITEM_OPENS_IN_MAIN: Partial<Record<ItemToolId, string>> = {
  opeds: 'Op-eds open in the main window in the desktop app.',
  inquiry: 'Inquiries open in the main window in the desktop app.',
};

/** `topicOpen`: the page's topic is open to anonymous readers (t/2793), so its pages can be linked to; absent or false keeps the signed-in-only wording. */
/** Whether pages of the page's topic are known to be open to anonymous readers, for the Share wording (t/2791, Design p/25#1426): only a NON-default topic says so; the default topic keeps its own Share logic exactly as it was. */
export function topicOpenFromConfig(topic: { isDefault: boolean; open?: boolean } | undefined): boolean {
  return topic?.isDefault === false && topic.open === true;
}

export interface ActionEnv { desktop: boolean; isPhone?: boolean; topicOpen?: boolean }

export type ShareAction =
  | { kind: 'provider'; provider: ShareProvider }
  /** A step of its own publishes the place (a debate's Share with Community); the icon runs it and toasts the outcome. */
  | { kind: 'publish'; publisher: PlacePublisher }
  /** Copy this page's own address (`origin + place.path`). `label` is the tooltip and accessible name. */
  | { kind: 'address'; label: string }
  | { kind: 'disabled'; reason: string };

export type WindowAction =
  | { kind: 'item'; place: ItemPlace }
  | { kind: 'address' }
  | { kind: 'disabled'; reason: string }
  | { kind: 'hidden' };

const ITEM_TOOLS: ReadonlySet<string> = new Set(['chat', 'debate', 'opeds', 'inquiry']);

/** The item id of an item place, or null for a library, a non-item place and a place with no id. */
export function itemIdOf(place: Pick<PlaceInfo, 'tool' | 'placeKey'>): string | null {
  if (!ITEM_TOOLS.has(place.tool)) return null;
  const id = place.placeKey.slice(place.placeKey.indexOf(':') + 1);
  return id && id !== 'none' ? id : null;
}

const isPublicCommunityPath = (path: string) => /[?&]community=1(?:&|$)/.test(path);

/** A public (community) debate copies its link; anything else goes through Share with Community, or says why the viewer cannot. */
function shareForDebate(place: PlaceInfo): ShareAction {
  if (isPublicCommunityPath(place.path)) return { kind: 'address', label: 'Copy public link' };
  const publisher = getPlacePublisher(place);
  if (publisher?.fromCommunity?.()) return { kind: 'address', label: 'Copy link' }; // t/2467: a community debate (or a copy of one) is not published again
  const reason = publisher ? publisher.unavailableReason() : REASON_SIGN_IN_TO_SHARE;
  return publisher && !reason ? { kind: 'publish', publisher } : { kind: 'disabled', reason: reason ?? REASON_SIGN_IN_TO_SHARE };
}

function shareForItem(place: PlaceInfo, provider: ShareProvider | null): ShareAction {
  if (provider) return { kind: 'provider', provider };
  if (place.tool === 'chat') return { kind: 'disabled', reason: REASON_CHAT_NOT_SHAREABLE };
  if (place.tool === 'debate') return shareForDebate(place);
  return { kind: 'disabled', reason: REASON_SIGN_IN_TO_SHARE };
}

export function shareActionFor(place: PlaceInfo, env: ActionEnv): ShareAction {
  const isItem = itemIdOf(place) !== null;
  // The desktop app has no public link of its own: a debate keeps its Share with Community step, everything else says so.
  if (env.desktop) return place.tool === 'debate' && isItem ? shareForDebate(place) : { kind: 'disabled', reason: REASON_WEB_ONLY };
  if (isItem) return shareForItem(place, getShareProvider(place));
  const provider = getShareProvider(place); // a POV node
  if (provider) return { kind: 'provider', provider };
  if (ITEM_TOOLS.has(place.tool)) return { kind: 'address', label: 'Copy a link to this list' };
  if (place.tool === 'rosetta-stone') return { kind: 'address', label: 'Copy a link to this page' };
  // t/2791 (Design, ruling 2): the sentence 'only signed-in people can open this page' is for a closed topic; an open topic's page can be linked to.
  if (env.topicOpen) return { kind: 'address', label: 'Copy a link to this page' };
  return { kind: 'disabled', reason: REASON_PAGE_SIGNED_IN_ONLY };
}

export function windowActionFor(place: PlaceInfo, env: ActionEnv): WindowAction {
  if (env.isPhone) return { kind: 'hidden' }; // a second tab is not a phone workflow (t/4772); Share stays
  const id = itemIdOf(place);
  if (id) {
    const itemPlace: ItemPlace = { tool: place.tool as ItemToolId, id, path: place.path };
    if (canOpenInNewWindow(itemPlace)) return { kind: 'item', place: itemPlace };
    return { kind: 'disabled', reason: REASON_ITEM_OPENS_IN_MAIN[itemPlace.tool] ?? REASON_PAGE_OPENS_IN_MAIN };
  }
  return env.desktop ? { kind: 'disabled', reason: REASON_PAGE_OPENS_IN_MAIN } : { kind: 'address' };
}
