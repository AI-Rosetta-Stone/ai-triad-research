// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S2-3: every link the web client COPIES or SHARES carries the page's topic prefix (an absolute address from `absolutePageAddress`), so a link copied on a
// /t/<id>/ page opens that topic and not the default one. One test per builder; each runs on a topic page and on the default (unprefixed) page.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { shareOpEdSet, shareInquiry, fetchWithSessionRecovery } = vi.hoisted(() => ({ shareOpEdSet: vi.fn(), shareInquiry: vi.fn(), fetchWithSessionRecovery: vi.fn() }));
vi.mock('@bridge', () => ({ api: { shareOpEdSet, shareInquiry, unshareOpEdSet: vi.fn(), unshareInquiry: vi.fn() } }));
vi.mock('../bridge/web-bridge', () => ({ fetchWithSessionRecovery }));
vi.mock('../hooks/useInquiryStore', () => ({ useInquiryStore: { getState: () => ({ result: { request: { question: 'q' } }, jobId: 'job1' }) } }));
vi.mock('../components/inquiry/InquiryShareDialog', () => ({ InquiryShareDialog: () => null }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { absolutePageAddress, __resetPageTopicForTests } from './siteAddress';
import { getShareProvider } from '../navigation/shareProvider';
import type { PlaceInfo } from '../navigation/types';
import '../components/opeds/opedShareProvider';
import '../components/inquiry/inquiryShareProvider';
import '../navigation/povShareProvider';
import { shareChatRest } from '../bridge/chatShare';

const ORIGIN = window.location.origin;
const place = (tool: string, placeKey: string): PlaceInfo => ({ tool, placeKey, path: '/x', label: 'x', crumbs: [] } as unknown as PlaceInfo);

function openPage(path: string): void {
  vi.stubEnv('VITE_TARGET', 'web');
  window.history.pushState({}, '', path);
  __resetPageTopicForTests();
}

describe.each([
  { page: '/t/energy-policy/', prefix: '/t/energy-policy' },
  { page: '/', prefix: '' },
])('copied and shared links on the page $page', ({ page, prefix }) => {
  beforeEach(() => {
    shareOpEdSet.mockReset().mockResolvedValue({ shareId: 'sh 1' });
    shareInquiry.mockReset().mockResolvedValue({ shareId: 'in1' });
    fetchWithSessionRecovery.mockReset().mockResolvedValue({ ok: true, status: 201, json: () => Promise.resolve({ id: 'chat1', expires_at: '2027-01-01T00:00:00Z' }) });
    openPage(page);
  });
  afterEach(() => { vi.unstubAllEnvs(); window.history.pushState({}, '', '/'); __resetPageTopicForTests(); });

  it('absolutePageAddress: the origin, the prefix, then the path', () => {
    expect(absolutePageAddress('/share/x?a=1#h')).toBe(`${ORIGIN}${prefix}/share/x?a=1#h`);
  });

  it('op-ed share link', async () => {
    const p = getShareProvider(place('opeds', 'opeds:set1'));
    expect(await p!.create()).toBe(`${ORIGIN}${prefix}/share/oped/sh%201`);
  });

  it('inquiry share link', async () => {
    const p = getShareProvider(place('inquiry', 'inquiry:job1'));
    expect(await p!.create()).toBe(`${ORIGIN}${prefix}/inquiries/in1`);
  });

  it('public POV node link', async () => {
    const p = getShareProvider(place('taxonomy', 'taxonomy:acc-beliefs-001'));
    expect(await p!.current()).toBe(`${ORIGIN}${prefix}/share/pov/acc-beliefs-001`);
  });

  it('chat share link', async () => {
    const r = await shareChatRest('c1', { title: 't', messages: [] });
    expect(r.url).toBe(`${ORIGIN}${prefix}/share/chat/chat1`);
  });
});
