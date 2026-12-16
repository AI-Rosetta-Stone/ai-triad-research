// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1987 (t/1982, TL t/1981 target 3): every renderer request to /api carries X-Client-Build, so the server can log which build is
// polling. The bridge path adds it (resilience.ts); this scan fails when a bare fetch('/api...') appears without withClientBuild.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { withClientBuild, CLIENT_BUILD_HEADER, clientBuildId } from '../clientBuild';

const ROOT = join(__dirname, '..', '..');

/** Files allowed to call fetch('/api...') without the header. Each needs a reason. */
const ALLOWED: Record<string, string> = {
  // (none today: sendBeacon calls are not fetch and cannot carry headers, see analyticsEmitter.beaconFlush)
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '__tests__') sourceFiles(p, out); continue; }
    if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/** The text of each `fetch(` call whose first argument starts with a '/api string or template, up to its matching paren. */
function apiFetchCalls(src: string): string[] {
  const calls: string[] = [];
  // t/2177 S2: the address may be wrapped by the page-topic helper: fetch('/api/x') and fetch(pageAddress('/api/x')) are the same call.
  const re = /(?<![\w.])fetch\(\s*(?:pageAddress\(\s*)?(['"`])\/api/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 0; let i = m.index + 'fetch'.length;
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') { depth--; if (depth === 0) break; }
    }
    calls.push(src.slice(m.index, i + 1));
  }
  return calls;
}

describe('X-Client-Build on every renderer /api request (t/1987)', () => {
  it('no bare fetch to /api without withClientBuild', () => {
    const bare: string[] = [];
    for (const file of sourceFiles(ROOT)) {
      const rel = relative(ROOT, file).replace(/\\/g, '/');
      if (ALLOWED[rel]) continue;
      for (const call of apiFetchCalls(readFileSync(file, 'utf8'))) {
        if (!call.includes('withClientBuild')) bare.push(`${rel}: ${call.slice(0, 80).replace(/\s+/g, ' ')}`);
      }
    }
    expect(bare).toEqual([]);
  });

  it('the scanner sees the calls it should (guards against a regex that matches nothing)', () => {
    const calls = readFileSync(join(ROOT, 'lib', 'clientConfig.ts'), 'utf8');
    expect(apiFetchCalls(calls).length).toBeGreaterThanOrEqual(2);
    expect(apiFetchCalls("fetch('/api/x')")).toEqual(["fetch('/api/x')"]);
    expect(apiFetchCalls("fetch(`/api/x/${a(1)}`, { })")).toEqual(["fetch(`/api/x/${a(1)}`, { })"]);
    expect(apiFetchCalls("fetch(pageAddress('/api/x'), withClientBuild({}))")).toEqual(["fetch(pageAddress('/api/x'), withClientBuild({}))"]);
    expect(apiFetchCalls("fetch(pageAddress(`/api/x/${a(1)}`), { })")).toEqual(["fetch(pageAddress(`/api/x/${a(1)}`), { })"]);
  });

  it('withClientBuild adds the header, keeps the other headers, and leaves a caller-set value', () => {
    const added = withClientBuild({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(added.headers).toEqual({ 'Content-Type': 'application/json', [CLIENT_BUILD_HEADER]: clientBuildId() });
    expect(added.method).toBe('POST');
    const kept = withClientBuild({ headers: { 'x-client-build': 'abc' } });
    expect(kept.headers).toEqual({ 'x-client-build': 'abc' });
    expect(new Headers(withClientBuild({ headers: new Headers({ A: '1' }) }).headers).get(CLIENT_BUILD_HEADER)).toBe(clientBuildId());
  });
});
