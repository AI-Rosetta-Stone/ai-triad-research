// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S1 (Platform Architect, t/2177#5 S1 item 4): the ratchet. Every address the web client builds goes through `siteAddress` (renderer/lib/
// siteAddress.ts). Until S2 and S3 move the callers, this test only stops the number of addresses built outside it from RISING: per file, the count
// of string literals that start an API, WebSocket or auth address may not exceed the baseline, and no new file may appear. When a count falls the
// test fails too, asking for the baseline to be lowered (so progress cannot be undone). It reaches zero at the end of S3 and is absolute then.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve, relative, sep } from 'path';
import baseline from './siteAddress.baseline.json';

const RENDERER = resolve(__dirname, '..');
const SELF = ['lib/siteAddress.ts'];
const ADDRESS = /['"`]\/(?:api|ws|\.auth)\//g;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

function counts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const file of sourceFiles(RENDERER)) {
    const rel = relative(RENDERER, file).split(sep).join('/');
    if (SELF.includes(rel)) continue;
    const n = [...readFileSync(file, 'utf-8').matchAll(ADDRESS)].length;
    if (n > 0) out[rel] = n;
  }
  return out;
}

describe('addresses built outside siteAddress (t/2177 ratchet)', () => {
  const now = counts();
  const base = baseline as Record<string, number>;

  it('no file builds more addresses than its baseline, and no new file builds any', () => {
    const rose = Object.entries(now).filter(([f, n]) => n > (base[f] ?? 0)).map(([f, n]) => `${f}: ${base[f] ?? 0} -> ${n}`);
    expect(rose, 'build the address with siteAddress(topic, path) from renderer/lib/siteAddress.ts').toEqual([]);
  }, 60_000);

  it('the baseline is tight: when a count falls, lower it in siteAddress.baseline.json', () => {
    const fell = Object.entries(base).filter(([f, n]) => (now[f] ?? 0) < n).map(([f, n]) => `${f}: ${n} -> ${now[f] ?? 0}`);
    expect(fell, 'lower these in siteAddress.baseline.json (the ratchet only turns one way)').toEqual([]);
  });
});
