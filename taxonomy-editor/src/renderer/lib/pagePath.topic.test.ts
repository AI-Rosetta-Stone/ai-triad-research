// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S2-4 (Platform Architect p/494#34): the app routes by PATH, so on a /t/<id>/ page every reader sees the path with the prefix removed (`pagePath`) and
// every history write puts the prefix back (`pageAddress`). Each case runs on a topic page and on the default page.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { pagePath, stripTopicPrefix, wsAddress, __resetPageTopicForTests } from './siteAddress';
import { publicViewOf } from '../routing/publicView';
import { shareIdFromInquiryPath } from '../components/PublicInquiryView';
import { shareIdFromOpEdPath } from '../components/PublicOpEdView';
import { nodeIdFromSharePath } from '../components/PublicPovView';
import { draftIdFromPath } from '../components/communityDraft/CommunityDraftView';
import { WebHistory } from '../navigation/navHistory';

function openPage(path: string, target: 'web' | 'desktop' = 'web'): void {
  vi.stubEnv('VITE_TARGET', target);
  window.history.pushState(null, '', path);
  __resetPageTopicForTests();
}

afterEach(() => { vi.unstubAllEnvs(); window.history.pushState(null, '', '/'); __resetPageTopicForTests(); sessionStorage.clear(); });

describe('stripTopicPrefix', () => {
  it('removes only this topic\'s prefix', () => {
    expect(stripTopicPrefix('/t/energy/share/pov/acc-beliefs-001', 'energy')).toBe('/share/pov/acc-beliefs-001');
    expect(stripTopicPrefix('/t/energy', 'energy')).toBe('/');
    expect(stripTopicPrefix('/t/energy/', 'energy')).toBe('/');
    expect(stripTopicPrefix('/t/energyx/a', 'energy')).toBe('/t/energyx/a');
    expect(stripTopicPrefix('/share/pov/x', 'energy')).toBe('/share/pov/x');
    expect(stripTopicPrefix('/t/energy/a', null)).toBe('/t/energy/a');
  });
});

describe.each([
  { page: '/t/energy/', prefix: '/t/energy' },
  { page: '/', prefix: '' },
])('on the page $page', ({ prefix }) => {
  beforeEach(() => { /* each case opens its own page */ });

  it('pagePath is the path without the prefix, whatever the page', () => {
    openPage(`${prefix}/share/pov/acc-beliefs-001`);
    expect(pagePath()).toBe('/share/pov/acc-beliefs-001');
    __resetPageTopicForTests();
    openPage(`${prefix}/debate`);
    expect(pagePath()).toBe('/debate');
  });

  it('each public page is chosen, and its id is read, as on the unprefixed address', () => {
    const cases: Array<[string, ReturnType<typeof publicViewOf>]> = [
      ['/share/pov/acc-beliefs-001', 'pov'], ['/share/opeds', 'opedIndex'], ['/share/opeds/', 'opedIndex'], ['/share/oped/s1', 'oped'],
      ['/inquiries/q1', 'inquiry'], ['/community/draft/drf_ab12', 'communityDraft'], ['/debate', null], ['/', null],
    ];
    for (const [path, kind] of cases) {
      openPage(`${prefix}${path}`);
      expect(publicViewOf(pagePath()), path).toBe(kind);
    }
    openPage(`${prefix}/share/pov/acc-beliefs-001`);
    expect(nodeIdFromSharePath(pagePath())).toBe('acc-beliefs-001');
    openPage(`${prefix}/share/oped/s1`);
    expect(shareIdFromOpEdPath(pagePath())).toBe('s1');
    openPage(`${prefix}/inquiries/q1`);
    expect(shareIdFromInquiryPath(pagePath())).toBe('q1');
    openPage(`${prefix}/community/draft/drf_ab12`);
    expect(draftIdFromPath(pagePath())).toBe('drf_ab12');
  });

  it('a navigation keeps the prefix in the address bar, and the stored entry stays unprefixed', () => {
    openPage(`${prefix}/`);
    const h = new WebHistory();
    h.push({ path: '/opeds', placeKey: 'opeds:none', label: 'Op-Eds' });
    expect(window.location.pathname).toBe(`${prefix}/opeds`);
    expect(h.current()?.path).toBe('/opeds');
    h.replace({ path: '/opeds/set1?view=a', placeKey: 'opeds:set1', label: 'Set' });
    expect(window.location.pathname + window.location.search).toBe(`${prefix}/opeds/set1?view=a`);
    expect(h.current()?.path).toBe('/opeds/set1?view=a');
  });
});

describe('a stored entry saved before the prefix was handled (Quality #7761 note)', () => {
  it('a path that already carries this page\'s prefix is written once, not refused', () => {
    openPage('/t/energy/');
    const h = new WebHistory();
    expect(() => h.push({ path: '/t/energy/opeds', placeKey: 'opeds:none', label: 'Op-Eds' })).not.toThrow();
    expect(window.location.pathname).toBe('/t/energy/opeds');
    expect(() => h.replace({ path: '/t/energy/opeds/set1', placeKey: 'opeds:set1', label: 'Set' })).not.toThrow();
    expect(window.location.pathname).toBe('/t/energy/opeds/set1');
  });
});

describe('wsAddress (t/2177 S3-1)', () => {
  it('is the page\'s scheme and host, then the path with the topic prefix', () => {
    openPage('/t/energy/');
    expect(wsAddress('/ws/events')).toBe(`ws://${window.location.host}/t/energy/ws/events`);
    openPage('/');
    expect(wsAddress('/ws/events')).toBe(`ws://${window.location.host}/ws/events`);
    openPage('/t/energy/');
    expect(wsAddress('/ws/terminal')).toBe(`ws://${window.location.host}/t/energy/ws/terminal`);
  });
});

describe('the desktop build', () => {
  it('reads and writes its path unchanged, whatever it contains', () => {
    openPage('/t/energy/share/pov/x', 'desktop');
    expect(pagePath()).toBe('/t/energy/share/pov/x');
  });
});
