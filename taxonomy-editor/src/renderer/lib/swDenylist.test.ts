// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S3-1: the service worker's navigation deny-list (vite.config.ts `navigateFallbackDenylist`), on the default site and under a /t/<id> prefix.
// The patterns live in vite.config.ts only (a renderer module imported by the config would have to be listed in the gate tooling's config-hash inputs, DevOps' files);
// this test reads the array out of the config text and runs it, so the config is what is tested.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function configDenylist(): RegExp[] {
  const cfg = readFileSync(resolve(__dirname, '../../../vite.config.ts'), 'utf-8');
  const m = /navigateFallbackDenylist:\s*(\[[^\n]*\]),/.exec(cfg);
  if (!m) throw new Error('navigateFallbackDenylist: [ ... ] not found on one line in vite.config.ts');
  return new Function(`return ${m[1]};`)() as RegExp[];
}

const denied = (p: string): boolean => configDenylist().some(re => re.test(p));

describe('service worker navigation deny-list (read from vite.config.ts)', () => {
  it('has the three patterns', () => { expect(configDenylist()).toHaveLength(3); });

  it.each([
    '/api/flight-recorder/view/x.json', '/.auth/login/github', '/.auth/anonymous', '/login', '/login?next=/',
    '/t/energy/api/flight-recorder/view/x.json', '/t/energy/.auth/anonymous', '/t/energy/login',
  ])('%s goes to the network', (p) => { expect(denied(p)).toBe(true); });

  it.each([
    '/', '/debate', '/share/pov/acc-beliefs-001', '/inquiries/q1', '/community/draft/drf_1',
    '/t/energy/', '/t/energy/debate', '/t/energy/share/pov/acc-beliefs-001', '/t/energy/inquiries/q1',
    '/apifoo', '/t/energy/apifoo', '/t//api/x', '/t/a/b/api/x',
  ])('%s is answered with the app shell', (p) => { expect(denied(p)).toBe(false); });
});
