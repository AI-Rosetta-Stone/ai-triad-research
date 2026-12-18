// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2602 (TL ruling t/2602#2): GUARD. Every `/api/...` address a web bridge file requests is one the server registers a route for, so a call that nothing serves cannot come back
// (the Validation tool and the Phrases fallback asked for `/api/research/...` and got 404 for months). Static, like `server/__tests__/extractRoutes.ts` (the server boots at import).
// A call with no route is allowed only if it is listed in DESKTOP_ONLY_GAPS below, with its reason; a stale entry (the route now exists, or the call is gone) fails too.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.join(here, '..', '..', 'server');

/** Route registrations read from the server's SOURCE (no import: the renderer must not import server code, depcruise `renderer-not-to-server`): every `get|post|put|patch|del('/path'` at the start of a line,
 *  as `server/__tests__/extractRoutes.ts` matches them. A superset of the live table (it also sees a file no one registers), which only makes this guard more lenient, never wrongly strict. */
function serverRoutes(dir: string): Array<{ method: string; path: string }> {
  const out: Array<{ method: string; path: string }> = [];
  const METHOD: Record<string, string> = { get: 'GET', post: 'POST', put: 'PUT', patch: 'PATCH', del: 'DELETE' };
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { out.push(...serverRoutes(full)); continue; }
    if (!entry.name.endsWith('.ts')) continue;
    for (const line of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
      const m = /^\s*(get|post|put|patch|del)\(\s*['"]([^'"]+)['"]/.exec(line);
      if (m) out.push({ method: METHOD[m[1]], path: m[2] });
    }
  }
  return out;
}
const routes = serverRoutes(serverDir);

/** `METHOD /api/path` (template holes as `X`) calls the web bridge makes that the server has no route for, each with why that is acceptable. */
const DESKTOP_ONLY_GAPS: Readonly<Record<string, string>> = Object.freeze({
  'POST /api/data/changed-files': 'git working-tree status is a desktop feature; the bridge catches the 404, WARNs and returns [] (Platform Architect t/2584#10)',
  'POST /api/data/file-diff': 'git diff of a working file is a desktop feature; the bridge catches the 404, WARNs and returns an empty diff',
  'POST /api/focus-node': 'inter-app focus: the server registers `/focus-node` (no /api prefix, session.ts) and the web fire-and-forget post is a no-op on 404; owner: TaxonomyServer to align the prefix or drop the call',
  'POST /api/taxonomy/synthetic-embeddings': 'the server serves the GET only; updating synthetic embeddings is desktop-only (the hosted corpus is read-only)',
});

/** Addresses the server answers BEFORE the route table (a middleware), so the table does not list them. */
const SERVED_OUTSIDE_TABLE: ReadonlySet<string> = new Set(['/api/auth/anonymous']); // server/anonAuthEndpoints.ts: POST, the bridge's session-recovery path

const VERB_METHOD: Record<string, string> = { get: 'GET', bridgeGet: 'GET', post: 'POST', bridgePost: 'POST', put: 'PUT', del: 'DELETE', patch: 'PATCH' };
/** Calls whose HTTP method is the caller's own (fetch wrappers, address builders): the address must exist under SOME method. */
const ANY_METHOD = new Set(['resilientFetch', 'fetchWithSessionRecovery', 'pageAddress', 'categorizeEndpoint']);

/** `/api/x/${id}?q=${y}` -> `/api/x/X`: holes become one segment, the query goes. A hole that holds a nested template is read up to its first `}`, so a trailing hole is just dropped. */
function normalise(address: string): string {
  const noQuery = address.split('?')[0];
  const holed = noQuery.replace(/(\/?)\$\{[^}]*\}?/g, (_m, slash: string) => (slash ? '/X' : '')); // a hole after a slash is a segment; one glued to a word (`${qs}`) is a suffix, dropped
  return holed.replace(/\/$/, '') || '/';
}

function routeRegex(p: string): RegExp {
  return new RegExp('^' + p.replace(/[.+?^$()|[\]\\]/g, String.raw`\$&`).replace(/:[A-Za-z_]+/g, '[^/]+').replace(/\*/g, '.*') + '$');
}
const table = routes.map(r => ({ method: r.method as string, re: routeRegex(r.path) }));

function bridgeCalls(): Array<{ key: string; method: string | null; address: string; file: string }> {
  const out: Array<{ key: string; method: string | null; address: string; file: string }> = [];
  for (const f of fs.readdirSync(here).filter(n => n.endsWith('.ts') && !n.includes('.test.') && n !== 'electron-bridge.ts')) {
    const src = fs.readFileSync(path.join(here, f), 'utf8');
    for (const m of src.matchAll(/([A-Za-z]+)\s*(?:<[^>()]*>)?\(\s*([`'"])(\/api\/[^`'"]*)\2/g)) {
      const verb = m[1];
      const address = normalise(m[3]);
      if (VERB_METHOD[verb]) out.push({ key: `${VERB_METHOD[verb]} ${address}`, method: VERB_METHOD[verb], address, file: f });
      else if (ANY_METHOD.has(verb)) out.push({ key: `ANY ${address}`, method: null, address, file: f });
      // anything else (startsWith('/api/ai/') prefix tests, etc.) is not a request
    }
  }
  return out;
}

const served = (c: { method: string | null; address: string }): boolean => SERVED_OUTSIDE_TABLE.has(c.address) || table.some(t => (c.method === null || t.method === c.method) && t.re.test(c.address));

describe('every address the web bridge requests has a server route (t/2602)', () => {
  const calls = bridgeCalls();

  it('finds the bridge calls and the server routes (the scan itself works)', () => {
    expect(routes.length).toBeGreaterThan(200);
    expect(calls.length).toBeGreaterThan(100);
  });

  it('no call is without a route unless it is a listed desktop-only gap', () => {
    const unserved = [...new Set(calls.filter(c => !served(c)).map(c => `${c.key} (${c.file})`))].filter(k => !(k.split(' (')[0] in DESKTOP_ONLY_GAPS));
    expect(unserved).toEqual([]);
  });

  it('every listed gap is still a gap: the call exists and the server still has no route (else delete the entry)', () => {
    for (const key of Object.keys(DESKTOP_ONLY_GAPS)) {
      const hit = calls.filter(c => c.key === key);
      expect(hit.length, `${key}: no bridge call any more`).toBeGreaterThan(0);
      expect(hit.some(served), `${key}: the server now serves it`).toBe(false);
    }
  });

  it('the /api/research address the Validation tool and Phrases used is no longer requested by the web bridge', () => {
    expect(calls.filter(c => c.address.startsWith('/api/research'))).toEqual([]);
  });
});
