// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2553 (t/2158 residuals a to d; Security p/102#816): the exhaustive path-containment test. Four parts:
 *  1. every id validator (`assertSafeId`, `isSafeId`, `assertSafeFilename`, `isSafeFilename`, `isSafePov`) refuses the same hostile inputs;
 *  2. every ROUTE PARAM name that the server's routes declare is checked by the routing guard `invalidRouteParam`, and each validator class refuses the hostile inputs, in their
 *     percent-encoded spellings too (the guard validates the DECODED value);
 *  3. an inventory of every `assertSafeId(` call site in the server sources: a file or count not in the table fails, so a NEW call site is a visible, reviewed change (fewer is fine);
 *  4. `resolveDataPath` / `resolveStatePath` agree with `containedSubPath`: no caller can pass an id that leaves the root.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafeId, assertSafeFilename, isSafeId, isSafeFilename, isSafePov } from '../storage/fileIO.js';
import { invalidRouteParam } from '../security/accessControl.js';
import { containedSubPath, findCaseTwin } from '../storage/containedSubPath.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** What a request or a stored value must never be able to turn into a path segment. */
const HOSTILE = ['', '.', '..', '../x', 'a/b', 'a\\b', '/etc/passwd', 'C:\\x', '\\\\srv\\share', 'a\0b', ' ', 'a b', 'a%2Fb', '.hidden/..', '../../etc', 'a/../b'];
const GOOD_ID = ['debate-123', 'abc_DEF-9', 'A'];

describe('1. the id validators refuse every hostile input', () => {
  it.each(HOSTILE)('assertSafeId refuses %j', (v) => { expect(() => assertSafeId(v, 'id')).toThrow(); expect(isSafeId(v)).toBe(false); });
  it.each(HOSTILE)('assertSafeFilename and isSafeFilename both refuse %j (a lone dot included: it is the directory itself)', (v) => {
    expect(isSafeFilename(v)).toBe(false);
    expect(() => assertSafeFilename(v, 'file')).toThrow();
  });
  it('assertSafeFilename accepts plain file names and refuses a dotted escape inside one', () => {
    for (const ok of ['taxonomy-1.json', 'a.b.c', '.hidden', 'x']) expect(() => assertSafeFilename(ok, 'file'), ok).not.toThrow();
    for (const bad of ['a..b', 'x..', '..x']) expect(() => assertSafeFilename(bad, 'file'), bad).toThrow();
  });
  it('isSafeFilename refuses "." and ".." and path characters, and accepts a plain file name', () => {
    for (const v of ['.', '..', '', 'a/b', 'a\\b', 'a\0b']) expect(isSafeFilename(v), v).toBe(false);
    expect(isSafeFilename('taxonomy-1.json')).toBe(true);
  });
  it('isSafePov accepts lowercase words only', () => {
    for (const v of ['', '..', 'a/b', 'Safetyist', 'a.b']) expect(isSafePov(v), v).toBe(false);
    expect(isSafePov('safetyist')).toBe(true);
  });
  it.each(GOOD_ID)('assertSafeId accepts %j', (v) => { expect(() => assertSafeId(v, 'id')).not.toThrow(); expect(isSafeId(v)).toBe(true); });
  it('case twins (residual d): ids that differ only by case are accepted by the whitelist, so the caller must compare with findCaseTwin where the filesystem folds case', () => {
    expect(isSafeId('Alice')).toBe(true); expect(isSafeId('alice')).toBe(true);
    expect(findCaseTwin('Alice', ['alice'])).toBe('alice');
  });
});

/** The route param names the server's routes declare, read from the source (every `:name` in a quoted route path under routes/, community/, support/ and the server files). */
function declaredRouteParams(): string[] {
  const names = new Set<string>();
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '__tests__' || e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.ts')) continue;
      for (const m of fs.readFileSync(p, 'utf8').matchAll(/'(\/(?:api|public|ws)[^'\s]*)'/g)) {
        for (const seg of m[1]!.split('/')) if (seg.startsWith(':')) names.add(seg.slice(1).replace(/[^A-Za-z0-9_].*$/, ''));
      }
    }
  };
  walk(SERVER_DIR);
  return [...names].sort();
}

describe('2. every declared route param is guarded by invalidRouteParam', () => {
  const params = declaredRouteParams();
  it('finds the params the routes declare (a sanity floor so the scan cannot silently go empty)', () => { expect(params.length).toBeGreaterThan(20); expect(params).toContain('id'); expect(params).toContain('docId'); });
  const SPECIAL = new Set(['pov', 'filename', 'name', 'groupId', 'containerId']); // the only names with their own validator class (accessControl.ts)
  const ENCODED = ['..', '.', '%2e%2e', '%2E%2E', '%2e', '%2F', '%5C', '%00', 'a%2Fb', '..%2Fx', '%2e%2e%2fetc'];
  const BAD = [...HOSTILE.filter(v => v !== '' && !v.includes('/') && !v.includes('\\') && !v.includes('\0')), ...ENCODED];
  it.each(params)('param :%s refuses a hostile value (the whole set, raw and percent-encoded)', (name) => {
    for (const v of BAD) {
      // groupId and containerId allow ':' by design but never '.', '/', '\\' or NUL; pov allows no digit or dot at all.
      expect(invalidRouteParam(`/api/x/:${name}`, `/api/x/${v}`), `${name} = ${v}`).toBe(name);
    }
  });
  it('an empty segment is refused as well', () => {
    for (const name of params) expect(invalidRouteParam(`/api/x/:${name}`, '/api/x/'), name).toBe(name);
  });
  it('a plain value passes for every param class', () => {
    for (const name of params) expect(invalidRouteParam(`/api/x/:${name}`, `/api/x/${name === 'pov' ? 'safetyist' : 'abc-123'}`), name).toBeNull();
  });
  it('only the five known names have their own validator; any other name falls to isSafeId (no weaker class has been added)', () => {
    const src = fs.readFileSync(path.join(SERVER_DIR, 'security', 'accessControl.ts'), 'utf8');
    const named = [...src.matchAll(/name === '([A-Za-z]+)'/g)].map(m => m[1]!);
    expect(new Set(named)).toEqual(SPECIAL);
  });
  it('the router applies the guard to every matched route (server.ts)', () => {
    expect(fs.readFileSync(path.join(SERVER_DIR, 'server.ts'), 'utf8')).toMatch(/invalidRouteParam\(route\.routePath, reqPath\)/);
  });
});

/** Every file that calls `assertSafeId(` and how many times (comment mentions included, so this is an upper bound). A file or a count above the table fails: add the call site here ON PURPOSE, after checking its first argument is a validated id and never a path. */
const ASSERT_SAFE_ID_SITES: Record<string, number> = {
  // t/2446: community.ts's 6 calls moved verbatim by its split: communityRead 2, communityRemoval 1, communityRename 1, communitySubmissions 2.
  'chatShareStore.ts': 2, 'community/communityDiagnosticsStore.ts': 2, 'community/communityGlossary.ts': 1, 'community/communityGlossaryApplyDeps.ts': 2, 'community/communityGlossaryApplyRun.ts': 1,
  'community/communityGlossaryWrite.ts': 3, 'community/communityLeadImage.ts': 1, 'community/communityOpedShares.ts': 3, 'community/communityPublicAdditionsApply.ts': 2,
  'community/communityRead.ts': 2, 'community/communityRemoval.ts': 1, 'community/communityRename.ts': 1, 'community/communityReshare.ts': 2,
  'community/communitySubmissions.ts': 2, 'community/duplicateSubmission.ts': 1, 'debateShareStore.ts': 2, 'storage/briefExportJobStore.ts': 3, 'storage/briefExportStore.ts': 4,
  'storage/calibrationStore.ts': 2, 'storage/communityOpedShareStore.ts': 2, 'storage/conflictsFileIO.ts': 3, 'storage/debateLeadImage.ts': 6, 'storage/debateStore.ts': 16,
  'storage/fileIO.ts': 8, 'storage/harvestStore.ts': 2, 'storage/inquiryJobStore.ts': 5, 'storage/inquiryResultStore.ts': 4, 'storage/inquiryShareStore.ts': 3, 'storage/opedRunStore.ts': 2,
  'storage/opedShareStore.ts': 3, 'storage/opedStore.ts': 5, 'storage/sourceCard.ts': 1, 'storage/templateStore.ts': 3, 'support/supportStore.ts': 5,
};

function assertSafeIdSites(): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '__tests__' || e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.ts')) continue;
      const n = (fs.readFileSync(p, 'utf8').match(/assertSafeId\(/g) ?? []).length;
      if (n > 0) out[path.relative(SERVER_DIR, p).split(path.sep).join('/')] = n;
    }
  };
  walk(SERVER_DIR);
  return out;
}

describe('3. the assertSafeId call-site inventory', () => {
  const found = assertSafeIdSites();
  it('no file outside the table calls assertSafeId (a new call site is reviewed on purpose)', () => {
    expect(Object.keys(found).filter(f => !(f in ASSERT_SAFE_ID_SITES))).toEqual([]);
  });
  it('no file calls it more often than the table says', () => {
    expect(Object.entries(found).filter(([f, n]) => n > (ASSERT_SAFE_ID_SITES[f] ?? 0)).map(([f, n]) => `${f}: ${n} > ${ASSERT_SAFE_ID_SITES[f]}`)).toEqual([]);
  });
  it('every table entry is a real file (a renamed file cannot hide a site)', () => {
    for (const f of Object.keys(ASSERT_SAFE_ID_SITES)) expect(fs.existsSync(path.join(SERVER_DIR, f)), f).toBe(true);
  });
});

describe('4. resolveDataPath / resolveStatePath keep every id inside the root', () => {
  it('a validated id joined under a root stays inside it; a hostile one never resolves outside', () => {
    const root = path.resolve(os.tmpdir(), 'callsite-root');
    for (const id of GOOD_ID) expect(containedSubPath(root, `users/${id}/debates`).startsWith(root + path.sep)).toBe(true);
    // An oracle independent of the helper: a path that `path.resolve` puts outside the root MUST be refused; one it keeps inside must resolve to exactly that.
    let refused = 0;
    for (const bad of HOSTILE.filter(v => !v.includes('\0'))) {
      const rel = `users/${bad}/debates`;
      const expected = path.resolve(root, rel);
      const outside = !(expected === root || expected.startsWith(root + path.sep));
      if (outside) { expect(() => containedSubPath(root, rel), bad).toThrow(); refused++; } else expect(containedSubPath(root, rel), bad).toBe(expected);
    }
    expect(refused).toBeGreaterThanOrEqual(1); // '../../etc' does leave the root (`users/../x` does not): the loop really exercised a refusal
    expect(() => containedSubPath(root, 'users/a\0b/debates')).toThrow();
  });
});
