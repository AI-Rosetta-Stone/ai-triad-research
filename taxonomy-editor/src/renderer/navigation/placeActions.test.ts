// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804: the matrix of docs/ux/debate-round2-breadcrumb-outline.md §2.1 and §2.2, row by row.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { itemIdOf, shareActionFor, windowActionFor, topicOpenFromConfig, REASON_WEB_ONLY } from './placeActions';
import { registerShareProvider, registerPlacePublisher, __resetShareProvidersForTest, type PlacePublisher, type ShareProvider } from './shareProvider';
import type { PlaceInfo, PlaceTool } from './types';

const electron = vi.fn(() => false);
vi.mock('@bridge', () => ({ isElectronMode: () => electron(), api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const place = (tool: PlaceTool, placeKey: string, path: string): PlaceInfo => ({ tool, placeKey, path, label: 'L', crumbs: [] });
const PROVIDER: ShareProvider = { label: 'Copy public link', needsConfirm: false, current: () => Promise.resolve(null), create: () => Promise.resolve('https://x/y') };
const PUBLISHER: PlacePublisher = { label: 'Share with Community', unavailableReason: () => null, publish: () => Promise.resolve('Submitted for review') };
const WEB = { desktop: false };
const DESKTOP = { desktop: true };

beforeEach(() => { __resetShareProvidersForTest(); electron.mockReturnValue(false); });

describe('itemIdOf', () => {
  it('is the id for an item place and null for a library or a non-item tool', () => {
    expect(itemIdOf(place('debate', 'debate:d1', '/debate/d1'))).toBe('d1');
    expect(itemIdOf(place('debate', 'debate:none', '/debate'))).toBeNull();
    expect(itemIdOf(place('conflicts', 'conflicts:c1', '/conflicts'))).toBeNull();
  });
});

describe('shareActionFor (§2.1)', () => {
  it('a debate in the community copies its public address', () => {
    expect(shareActionFor(place('debate', 'debate:d1', '/debate/d1?community=1'), WEB)).toEqual({ kind: 'address', label: 'Copy public link' });
  });
  it('a debate of the viewer that is not public runs Share with Community from the icon', () => {
    registerPlacePublisher('debate', () => PUBLISHER);
    expect(shareActionFor(place('debate', 'debate:d1', '/debate/d1'), WEB)).toEqual({ kind: 'publish', publisher: PUBLISHER });
  });
  it('a debate the viewer cannot publish (a guest, no publisher) is disabled with the reason', () => {
    registerPlacePublisher('debate', () => ({ ...PUBLISHER, unavailableReason: () => 'Sign in to share this.' }));
    expect(shareActionFor(place('debate', 'debate:d1', '/debate/d1'), WEB)).toEqual({ kind: 'disabled', reason: 'Sign in to share this.' });
    __resetShareProvidersForTest();
    expect(shareActionFor(place('debate', 'debate:d1', '/debate/d1'), WEB)).toEqual({ kind: 'disabled', reason: 'Sign in to share this.' });
  });
  it('only a community=1 query makes a debate public: community=10 and xcommunity=1 do not', () => {
    registerPlacePublisher('debate', () => PUBLISHER);
    for (const path of ['/debate/d1?community=10', '/debate/d1?xcommunity=1', '/debate/d1?view=brief&community=1x']) {
      expect(shareActionFor(place('debate', 'debate:d1', path), WEB)).toEqual({ kind: 'publish', publisher: PUBLISHER });
    }
    expect(shareActionFor(place('debate', 'debate:d1', '/debate/d1?view=brief&community=1&x=1'), WEB)).toEqual({ kind: 'address', label: 'Copy public link' });
  });
  it('on the desktop a debate library (no item) is web-only; only an open debate gets Share with Community', () => {
    registerPlacePublisher('debate', () => PUBLISHER);
    expect(shareActionFor(place('debate', 'debate:none', '/debate'), DESKTOP)).toEqual({ kind: 'disabled', reason: REASON_WEB_ONLY });
    expect(shareActionFor(place('debate', 'debate:d1', '/debate/d1'), DESKTOP)).toEqual({ kind: 'publish', publisher: PUBLISHER });
  });
  it('an op-ed or inquiry with a provider uses it; without one (guest, not the owner) it says to sign in', () => {
    registerShareProvider('opeds', () => PROVIDER);
    expect(shareActionFor(place('opeds', 'opeds:s1', '/opeds/s1'), WEB)).toEqual({ kind: 'provider', provider: PROVIDER });
    expect(shareActionFor(place('inquiry', 'inquiry:q1', '/inquiry/q1'), WEB)).toEqual({ kind: 'disabled', reason: 'Sign in to share this.' });
  });
  it('a chat has no link provider yet', () => {
    expect(shareActionFor(place('chat', 'chat:c1', '/chat/c1'), WEB)).toEqual({ kind: 'disabled', reason: 'Sharing chats is not available yet.' });
  });
  it('a POV node copies its public path through the taxonomy provider', () => {
    registerShareProvider('taxonomy', () => PROVIDER);
    expect(shareActionFor(place('taxonomy', 'taxonomy:acc-beliefs-001', '/taxonomy/acc-beliefs-001'), WEB).kind).toBe('provider');
  });
  it('a library copies its own address; Home copies the page address', () => {
    expect(shareActionFor(place('chat', 'chat:none', '/chat'), WEB)).toEqual({ kind: 'address', label: 'Copy a link to this list' });
    expect(shareActionFor(place('rosetta-stone', 'rosetta-stone', '/'), WEB)).toEqual({ kind: 'address', label: 'Copy a link to this page' });
  });
  it('another tool page is not known to be open to a signed-out visitor', () => {
    expect(shareActionFor(place('conflicts', 'conflicts:none', '/conflicts'), WEB)).toEqual({ kind: 'disabled', reason: 'Only signed-in people can open this page.' });
  });

  it("topicOpenFromConfig: only a non-default topic that is open says so; the default topic keeps its old Share logic whatever `open` says (Design p/25#1426)", () => {
    expect(topicOpenFromConfig({ isDefault: false, open: true })).toBe(true);
    expect(topicOpenFromConfig({ isDefault: false, open: false })).toBe(false);
    expect(topicOpenFromConfig({ isDefault: false })).toBe(false);
    expect(topicOpenFromConfig({ isDefault: true, open: true })).toBe(false);
    expect(topicOpenFromConfig(undefined)).toBe(false);
  });

  it('a page of a topic open to anonymous readers is linkable; the signed-in-only sentence is for a closed topic (t/2791, Design ruling 2)', () => {
    const open = { desktop: false, topicOpen: true };
    expect(shareActionFor(place('conflicts', 'conflicts:none', '/conflicts'), open)).toEqual({ kind: 'address', label: 'Copy a link to this page' });
    expect(shareActionFor(place('conflicts', 'conflicts:none', '/conflicts'), { desktop: false, topicOpen: false })).toEqual({ kind: 'disabled', reason: 'Only signed-in people can open this page.' });
    expect(shareActionFor(place('conflicts', 'conflicts:none', '/conflicts'), WEB)).toEqual({ kind: 'disabled', reason: 'Only signed-in people can open this page.' }); // unknown: today's wording
    expect(shareActionFor(place('conflicts', 'conflicts:none', '/conflicts'), { desktop: true, topicOpen: true })).toEqual({ kind: 'disabled', reason: REASON_WEB_ONLY }); // the desktop has no public link
  });
  it('the desktop app: the web-app reason everywhere, Share with Community for a debate', () => {
    registerShareProvider('opeds', () => PROVIDER);
    expect(shareActionFor(place('opeds', 'opeds:s1', '/opeds/s1'), DESKTOP)).toEqual({ kind: 'disabled', reason: 'Public links are made in the web app.' });
    expect(shareActionFor(place('conflicts', 'conflicts:none', '/conflicts'), DESKTOP)).toEqual({ kind: 'disabled', reason: 'Public links are made in the web app.' });
    registerPlacePublisher('debate', () => PUBLISHER);
    expect(shareActionFor(place('debate', 'debate:d1', '/debate/d1'), DESKTOP)).toEqual({ kind: 'publish', publisher: PUBLISHER });
  });
});

describe('windowActionFor (§2.2)', () => {
  it('item places on the web open in a new tab', () => {
    expect(windowActionFor(place('opeds', 'opeds:s1', '/opeds/s1'), WEB)).toEqual({ kind: 'item', place: { tool: 'opeds', id: 's1', path: '/opeds/s1' } });
  });
  it('chat and debate on the desktop open or focus the popout window', () => {
    electron.mockReturnValue(true);
    expect(windowActionFor(place('chat', 'chat:c1', '/chat/c1'), DESKTOP).kind).toBe('item');
    expect(windowActionFor(place('debate', 'debate:d1', '/debate/d1'), DESKTOP).kind).toBe('item');
  });
  it('op-eds and inquiries on the desktop are disabled with their own reason', () => {
    electron.mockReturnValue(true);
    expect(windowActionFor(place('opeds', 'opeds:s1', '/opeds/s1'), DESKTOP)).toEqual({ kind: 'disabled', reason: 'Op-eds open in the main window in the desktop app.' });
    expect(windowActionFor(place('inquiry', 'inquiry:q1', '/inquiry/q1'), DESKTOP)).toEqual({ kind: 'disabled', reason: 'Inquiries open in the main window in the desktop app.' });
  });
  it('every other place: the current address on the web, disabled on the desktop', () => {
    expect(windowActionFor(place('conflicts', 'conflicts:none', '/conflicts'), WEB)).toEqual({ kind: 'address' });
    expect(windowActionFor(place('chat', 'chat:none', '/chat'), WEB)).toEqual({ kind: 'address' });
    expect(windowActionFor(place('conflicts', 'conflicts:none', '/conflicts'), DESKTOP)).toEqual({ kind: 'disabled', reason: 'This page opens in the main window.' });
  });
  it('under 640 px the icon is not shown, on any place', () => {
    expect(windowActionFor(place('debate', 'debate:d1', '/debate/d1'), { desktop: false, isPhone: true })).toEqual({ kind: 'hidden' });
    expect(windowActionFor(place('conflicts', 'conflicts:none', '/conflicts'), { desktop: false, isPhone: true })).toEqual({ kind: 'hidden' });
  });
});
