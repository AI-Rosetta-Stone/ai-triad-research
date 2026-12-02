// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/590 (Security p/93#243, #245): the would-deny line carries the client build (X-Client-Build) so the 48 h baseline can
// count hits from the CURRENT bundle only. The header is attacker-controlled and informational: sanitised, bounded, the
// raw value never logged, the server's own build on a reserved key, and no allow/deny decision reads it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ warn: vi.fn(), ctxBuild: undefined as string | undefined }));
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, security: { ...real.log.security, warn: h.warn } }, getRequestContext: () => ({ requestId: 'r', clientBuild: h.ctxBuild }) };
});

import {
  sanitizeClientBuild, isCurrentBuild, recordAnonGetDenied, resetAnonGetDeniedCounts, anonGetDeniedCounts,
  CLIENT_BUILD_MAX_LEN, MAX_BUILDS_PER_PATTERN, CURRENT_BUILD_KEY, OTHER_BUILD_KEY,
} from '../security/anonGetAllowlist.js';
import { isAnonAllowedRoute } from '../security/accessControl.js';

const PATTERN = '/api/admin/review/stats';
const lines = () => h.warn.mock.calls.map(c => c[0] as { pattern: string; clientBuild: string | null; buildCount: number });
const savedSha = process.env.BUILD_SHA;
beforeEach(() => { resetAnonGetDeniedCounts(); h.warn.mockClear(); h.ctxBuild = undefined; process.env.BUILD_SHA = 'cafe1234567890abcdef'; });
afterEach(() => { if (savedSha === undefined) delete process.env.BUILD_SHA; else process.env.BUILD_SHA = savedSha; });

describe('t/590: sanitizeClientBuild', () => {
  it('keeps [A-Za-z0-9._-] and drops everything else, control characters included', () => {
    expect(sanitizeClientBuild('ab-12.3_x')).toBe('ab-12.3_x');
    expect(sanitizeClientBuild('a\r\nb\u0000 c<d>"e')).toBe('abcde');
  });
  it('cuts at 40 characters', () => {
    expect(sanitizeClientBuild('a'.repeat(100))).toBe('a'.repeat(CLIENT_BUILD_MAX_LEN));
  });
  it('empty, all-junk and non-string values are null', () => {
    for (const v of ['', '   ', '\r\n', '<>', undefined, null, 5, ['a', 'b']]) expect(sanitizeClientBuild(v)).toBeNull();
  });
});

describe('t/590: the build the server serves', () => {
  it('equal, or a short sha (7+ chars) that prefixes it; nothing else', () => {
    expect(isCurrentBuild('cafe1234567890abcdef')).toBe(true);
    expect(isCurrentBuild('cafe123')).toBe(true);
    expect(isCurrentBuild('cafe12')).toBe(false); // too short
    expect(isCurrentBuild('beef123')).toBe(false);
    expect(isCurrentBuild(null)).toBe(false);
    delete process.env.BUILD_SHA;
    expect(isCurrentBuild('cafe123')).toBe(false); // the server has no build id to compare with
    process.env.BUILD_SHA = 'unknown';
    expect(isCurrentBuild('unknown')).toBe(false); // both sides without a baked sha is not 'the current build'
    process.env.BUILD_SHA = 'cafe1234567890abcdef';
    expect(isCurrentBuild('unknown')).toBe(false);
    expect(isCurrentBuild('cafe1234567890abcdef'.slice(0, 12))).toBe(true); // the renderer sends the first 12 characters
  });
});

describe('t/590: the would-deny line', () => {
  it('logs the sanitised build and null when there is none; the by-pattern totals are unchanged', () => {
    recordAnonGetDenied(PATTERN, false, 'old-bundle-1');
    recordAnonGetDenied(PATTERN, false, null);
    expect(lines().map(l => l.clientBuild)).toEqual(['old-bundle-1', null]);
    expect(anonGetDeniedCounts()).toEqual({ [PATTERN]: 2 });
  });
  it('reads the build from the request context when none is passed', () => {
    h.ctxBuild = 'from-context';
    recordAnonGetDenied(PATTERN, false);
    expect(lines()[0].clientBuild).toBe('from-context');
  });
  it('samples per pattern AND build: an old-bundle hit does not use up the current bundle\'s first line', () => {
    recordAnonGetDenied(PATTERN, false, 'old-bundle-1');
    recordAnonGetDenied(PATTERN, false, 'cafe1234567890abcdef');
    expect(lines().map(l => l.clientBuild)).toEqual(['old-bundle-1', CURRENT_BUILD_KEY]);
  });
  it('caps distinct builds per pattern; the rest share "other"', () => {
    for (let i = 0; i < MAX_BUILDS_PER_PATTERN; i++) recordAnonGetDenied(PATTERN, false, `junk-${i}`);
    expect(lines()).toHaveLength(MAX_BUILDS_PER_PATTERN);
    recordAnonGetDenied(PATTERN, false, 'junk-over-the-cap');
    expect(lines().at(-1)?.clientBuild).toBe(OTHER_BUILD_KEY);
    recordAnonGetDenied(PATTERN, false, 'junk-0'); // an admitted build keeps its own key (2nd hit: not a power of ten, no line)
    expect(lines()).toHaveLength(MAX_BUILDS_PER_PATTERN + 1);
  });
  it('junk cannot take the reserved current key: with the cap full, a current-bundle hit is still counted on its own', () => {
    for (let i = 0; i < MAX_BUILDS_PER_PATTERN + 5; i++) recordAnonGetDenied(PATTERN, false, `junk-${i}`);
    h.warn.mockClear();
    recordAnonGetDenied(PATTERN, false, 'cafe1234567890abcdef');
    expect(lines()).toHaveLength(1);
    expect(lines()[0].clientBuild).toBe(CURRENT_BUILD_KEY);
  });
  it('never logs the raw header value', () => {
    const raw = 'bad value\r\nINJECT <script>alert(1)</script>';
    recordAnonGetDenied(PATTERN, false, sanitizeClientBuild(raw));
    const text = JSON.stringify(h.warn.mock.calls);
    expect(text).not.toContain('INJECT <script>');
    expect(text).not.toContain('\r\n');
    expect(text).toContain('badvalueINJECTscriptalert1script');
  });
});

describe('t/590: no allow/deny decision reads the build', () => {
  for (const enforce of ['0', '1']) {
    it(`ANON_GET_ALLOWLIST_ENFORCE=${enforce}: the verdict is the same for every build`, () => {
      process.env.ANON_GET_ALLOWLIST_ENFORCE = enforce;
      try {
        const verdicts = ['cafe1234567890abcdef', 'old-bundle', 'x'.repeat(40), undefined].map(b => {
          h.ctxBuild = b;
          return [isAnonAllowedRoute('GET', '/api/admin/review/stats'), isAnonAllowedRoute('GET', '/api/taxonomy/pov/acc')];
        });
        for (const v of verdicts) expect(v).toEqual(verdicts[0]);
      } finally { delete process.env.ANON_GET_ALLOWLIST_ENFORCE; }
    });
  }
});
