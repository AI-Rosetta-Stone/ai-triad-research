// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S3-1: the service worker's navigation deny-list, on the default site and under a /t/<id>/ prefix.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeniedNavigation, SW_NAVIGATE_FALLBACK_DENYLIST } from './swDenylist';

describe('service worker navigation deny-list', () => {
  it.each([
    '/api/flight-recorder/view/x.json', '/.auth/login/github', '/.auth/anonymous', '/login', '/login?next=/',
    '/t/energy/api/flight-recorder/view/x.json', '/t/energy/.auth/anonymous', '/t/energy/login',
  ])('%s goes to the network', (p) => { expect(isDeniedNavigation(p)).toBe(true); });

  it.each([
    '/', '/debate', '/share/pov/acc-beliefs-001', '/inquiries/q1', '/community/draft/drf_1',
    '/t/energy/', '/t/energy/debate', '/t/energy/share/pov/acc-beliefs-001', '/t/energy/inquiries/q1',
    '/apifoo', '/t/energy/apifoo', '/t//api/x', '/t/a/b/api/x',
  ])('%s is answered with the app shell', (p) => { expect(isDeniedNavigation(p)).toBe(false); });

  it('vite.config.ts uses this list (not its own copy)', () => {
    const cfg = readFileSync(resolve(__dirname, '../../../vite.config.ts'), 'utf-8');
    expect(cfg).toContain('navigateFallbackDenylist: SW_NAVIGATE_FALLBACK_DENYLIST');
    expect(SW_NAVIGATE_FALLBACK_DENYLIST).toHaveLength(3);
  });
});
