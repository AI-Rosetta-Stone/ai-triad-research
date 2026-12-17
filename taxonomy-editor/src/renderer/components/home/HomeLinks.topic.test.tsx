// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S3-4 (Quality p/57#953): the home page's own links are real `<a href>`s (a copied or ctrl-clicked link opens the address in a new tab), so on a page under
// /t/<id>/ their href carries the prefix; on the default page it is the plain path. The topic-pages smoke found ~60 unprefixed home links (`href={path}` from a variable);
// this pins the two components that built them without a browser.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { __resetPageTopicForTests } from '../../lib/siteAddress';

vi.mock('../../navigation/restore', () => ({ goToPath: vi.fn() }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => null }));
vi.mock('@bridge', () => ({ api: {}, isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { HomeStatusStrip } from './HomeStatusStrip';
import { HomeMoreWays } from './HomeSections';

function openPage(path: string): void {
  vi.stubEnv('VITE_TARGET', 'web');
  window.history.pushState({}, '', path);
  __resetPageTopicForTests();
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllEnvs(); window.history.pushState({}, '', '/'); __resetPageTopicForTests(); });

describe.each([
  { page: '/t/energy/', prefix: '/t/energy' },
  { page: '/', prefix: '' },
])('home links on the page $page', ({ page, prefix }) => {
  it('the status strip nav links (Chat, Op-Eds, Taxonomy) carry the page prefix in their href', () => {
    openPage(page);
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    const nav = screen.getByRole('navigation', { name: 'Home sections' });
    const hrefs = [...nav.querySelectorAll('a.home-strip-link')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([`${prefix}/chat`, `${prefix}/opeds`, `${prefix}/taxonomy/acc`]);
  });

  it('the "More ways to work" cards (AppLink) carry the page prefix in their href', () => {
    openPage(page);
    renderWithTopic(<HomeMoreWays />);
    const hrefs = [...document.querySelectorAll('a.home-card-link')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([`${prefix}/chat`, `${prefix}/opeds`, `${prefix}/taxonomy/acc`]);
  });
});
