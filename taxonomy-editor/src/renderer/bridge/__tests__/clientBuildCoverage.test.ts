// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1987 (t/1982, TL t/1981 target 3): every renderer request to /api carries X-Client-Build, so the server can log which build is
// polling. The bridge path adds it (resilience.ts); the scan that fails when a fetch to /api lacks withClientBuild lives in lib/siteAddress.guard.test.ts (one scanner, t/2177 S2-2).

import { describe, it, expect } from 'vitest';
import { withClientBuild, CLIENT_BUILD_HEADER, clientBuildId } from '../clientBuild';

describe('X-Client-Build helper (t/1987; the scan of every renderer fetch moved to lib/siteAddress.guard.test.ts, t/2177 S2-2)', () => {
  it('withClientBuild adds the header, keeps the other headers, and leaves a caller-set value', () => {
    const added = withClientBuild({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(added.headers).toEqual({ 'Content-Type': 'application/json', [CLIENT_BUILD_HEADER]: clientBuildId() });
    expect(added.method).toBe('POST');
    const kept = withClientBuild({ headers: { 'x-client-build': 'abc' } });
    expect(kept.headers).toEqual({ 'x-client-build': 'abc' });
    expect(new Headers(withClientBuild({ headers: new Headers({ A: '1' }) }).headers).get(CLIENT_BUILD_HEADER)).toBe(clientBuildId());
  });
});
