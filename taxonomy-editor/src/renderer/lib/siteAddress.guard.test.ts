// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S2-2 (Platform Architect, t/2177#14, #17): the one scanner over the renderer's request sinks, with two assertions that cannot drift apart because
// they read the same call sites:
//   A. ADDRESS: every request the web client makes takes its address from the helper (`pageAddress` / `siteAddress`, lib/siteAddress.ts), so a page under
//      /t/<id>/ never sends an unprefixed request. Sinks: fetch(, navigator.sendBeacon(, window.open(, `location.href =`, `href=` attributes holding an
//      address literal, new WebSocket( and new EventSource(.
//   B. HEADER: every fetch to /api carries X-Client-Build (`withClientBuild`, t/1987), so the server can log which build is polling.
// Replaces the S1 literal-count ratchet (a count of '/api/' literals, which the choke point made meaningless: the ~180 get('/api/...') arguments are
// prefixed in resilientFetch) and the fetch pattern that lived in bridge/__tests__/clientBuildCoverage.test.ts.
// A sink that must stay unprefixed is listed below WITH the reason. The list only shrinks: S3 removes the two WebSockets.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve, relative, sep } from 'path';

const RENDERER = resolve(__dirname, '..');
const HELPER = /^\s*(?:pageAddress|siteAddress|absolutePageAddress|historyAddress|wsAddress)\(/;
const ADDRESS_LITERAL = /['"`]\/(?:(?:api|ws|share|inquiries|community)\/|\.auth\/(?!login\/|logout)|login\b)/;
/** t/2177 S3-1 (PA p/494#43): the hosting platform's Easy Auth addresses are at the ROOT, never prefixed: a literal of one is fine as it stands, and one passed THROUGH the helper fails. `/.auth/anonymous` is ours and goes through the helper. */
const PLATFORM_AUTH = /^\s*['"`]\/\.auth\/(?:login\/|logout)/;
const HELPER_ON_PLATFORM_AUTH = /^\s*(?:pageAddress|siteAddress|absolutePageAddress|historyAddress|wsAddress)\(\s*['"`]\/\.auth\/(?:login\/|logout)/;

/** `file :: the first argument's text (trimmed, up to 60 chars)` -> why it is not built by the helper. */
const ALLOWED: Record<string, string> = {
  'hooks/usePrecache.ts :: url': 'the default topic\'s camp files; on a topic page usePrecache does not run at all (one WARN), so this address is never used there',
  'hooks/usePrecache.ts :: caches.open': 'the Cache API store name is not an address',
  'utils/recordingLazy.ts :: url': 'a dev-server module probe, tree-shaken out of production bundles (import.meta.hot only)',
  'lib/flightRecorderInit.ts :: `${key}.map`': 'a static source map beside the bundle, served at /assets for every topic (the bundle base is /): not topic data',
  'components/settings/RuntimeConfigPanel.tsx :: ': 'a local useCallback named fetch (no arguments), not window.fetch',
  'utils/loadDocument.ts :: url': 'the wrapper around location.assign (a mock seam, t/843); its one caller builds the address with pageAddress, which the sink below checks',
  'bootstrap.ts :: location.href': 'a HEAD freshness check of the own address of the page, already specific to the topic page',
  'components/settings/GeminiOnboardingModal.tsx :: AI_STUDIO_URL': 'an external https address, not ours',
  'bridge/web-bridge.ts :: url': 'an external https URL (the line above it tests for http(s) before opening)',
  'components/debate-diagnostics/window/useDiagnosticsState.ts :: newHash': 'a hash-only address (`#...`): it keeps the page\'s own path, prefix included',
  'components/chat/ChatWorkspace.tsx :: next': 'a hash-only address (`#chat-window?id=...`): it keeps the page\'s own path, prefix included',
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '__tests__') sourceFiles(p, out); continue; }
    if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/** Comments removed (a `fetch()` in prose is not a call). Only whole-line and trailing `//` comments after whitespace, and block comments: a `//` inside a URL string has no space before it. */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
}

export interface Call { kind: string; text: string; first: string }

/** The `n`th (0-based) argument of a call text `name(...)`: between top-level commas. */
function nthArg(call: string, open: number, n: number): string {
  let depth = 0; let inStr: string | null = null; let seen = 0; let from = open + 1;
  for (let i = open; i < call.length; i++) {
    const c = call[i];
    if (inStr) { if (c === '\\') i++; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) return seen === n ? call.slice(from, i) : ''; }
    else if (c === ',' && depth === 1) { if (seen === n) return call.slice(from, i); seen++; from = i + 1; }
  }
  return seen === n ? call.slice(from) : '';
}

/** The first argument of a call text `name(...)`: up to the first top-level comma. */
function firstArg(call: string, open: number): string {
  return nthArg(call, open, 0);
}

/** Each sink call in `src`: its kind, its whole text (to the matching paren) and its first argument. Exported for the self-checks. */
export function sinkCalls(src: string): Call[] {
  const calls: Call[] = [];
  const re = /(?<![\w.])(fetch|new WebSocket|new EventSource)\(|navigator\.sendBeacon\(|window\.open\(|(?<!function )loadDocument\(|(?:window\.)?location\.(?:assign|replace)\(|caches\.open\(|(?<![\w.])(?:window\.)?history\.(?:pushState|replaceState)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    let depth = 0; let i = open; let inStr: string | null = null;
    for (; i < src.length; i++) {
      const c = src[i];
      if (inStr) { if (c === '\\') i++; else if (c === inStr) inStr = null; continue; }
      if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) break; }
    }
    const text = src.slice(m.index, i + 1);
    const kind = m[1] ?? m[0].replace(/\($/, '').replace(/^window\.(?=location|history)/, '');
    // history.pushState(state, title, URL): the address is the THIRD argument (t/2177 S2-4).
    const first = (kind.startsWith('history.') ? nthArg(text, text.indexOf('('), 2) : firstArg(text, text.indexOf('('))).trim();
    calls.push({ kind, text, first });
  }
  return calls;
}

/** The `href=` attributes and `location.href =` assignments that hold an address literal directly (the helper form `href={pageAddress(...)}` does not match). */
export function bareAddressAttributes(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/(?:href|src|action|poster)=\{?\s*['"`]\/(?:(?:api|ws|share|inquiries|community)\/|\.auth\/(?!login\/|logout)|login\b)[^\s>}]{0,40}/g)) out.push(m[0]);
  for (const m of src.matchAll(/location\.href\s*=\s*[^;\n]{0,80}/g)) if (ADDRESS_LITERAL.test(m[0]) && !/=\s*(?:pageAddress|siteAddress)\(/.test(m[0])) out.push(m[0]);
  return out;
}

const key = (rel: string, first: string): string => `${rel} :: ${first.replace(/\s+/g, ' ').slice(0, 140)}`;

function scan(): { address: string[]; header: string[]; used: Set<string>; sinks: number } {
  const address: string[] = []; const header: string[] = []; const used = new Set<string>(); let sinks = 0;
  for (const file of sourceFiles(RENDERER)) {
    const rel = relative(RENDERER, file).split(sep).join('/');
    const src = stripComments(readFileSync(file, 'utf-8'));
    for (const call of sinkCalls(src)) {
      sinks++;
      const label = call.kind === 'new WebSocket' || call.kind === 'new EventSource' ? `${call.kind} ${call.first}` : call.first;
      const k = key(rel, label);
      const blankWindow = call.kind === 'window.open' && /^(?:''|""|'about:blank')$/.test(call.first); // a new empty window, not an address
      if (HELPER_ON_PLATFORM_AUTH.test(call.first)) address.push(`${rel}: ${call.kind}(${call.first.slice(0, 60)}) puts a platform address (/.auth/login, /.auth/logout) through the helper`);
      const ok = blankWindow || PLATFORM_AUTH.test(call.first) || HELPER.test(call.first) || ((call.kind === 'window.open' || call.kind === 'loadDocument') && /\b(?:absolutePageAddress|pageAddress)\(/.test(call.first)) || call.kind === 'caches.open' && ALLOWED[`${rel} :: caches.open`] !== undefined;
      if (!ok) {
        if (ALLOWED[k] !== undefined) used.add(k);
        else if (call.kind === 'caches.open') address.push(`${rel}: caches.open (unlisted)`);
        else address.push(`${rel}: ${call.kind}(${call.first.slice(0, 60)})`);
      } else if (call.kind === 'caches.open') used.add(`${rel} :: caches.open`);
      // B: the header, on every fetch whose address is an /api one (literal or built by the helper).
      if (call.kind === 'fetch' && /\/api\//.test(call.first) && !call.text.includes('withClientBuild')) header.push(`${rel}: ${call.text.slice(0, 80).replace(/\s+/g, ' ')}`);
    }
    for (const a of bareAddressAttributes(src)) address.push(`${rel}: ${a.slice(0, 70)}`);
  }
  return { address, header, used, sinks };
}

describe('every renderer request sink takes its address from the helper (t/2177 S2-2, assertion A)', () => {
  const r = scan();
  it('no sink builds an address by hand, except the listed ones', () => {
    expect(r.address, 'use pageAddress(\'/api/...\') from renderer/lib/siteAddress.ts, or list the sink in ALLOWED with the reason').toEqual([]);
  }, 60_000);

  it('every listed exception still exists (the list only shrinks)', () => {
    const stale = Object.keys(ALLOWED).filter(k => !r.used.has(k));
    expect(stale, 'remove these from ALLOWED').toEqual([]);
  });

  it('sees the sinks it should (guards against a pattern that matches nothing)', () => {
    expect(r.sinks).toBeGreaterThanOrEqual(15);
  });
});

describe('every renderer fetch to /api carries X-Client-Build (t/1987, assertion B)', () => {
  it('no fetch to /api without withClientBuild', () => {
    expect(scan().header).toEqual([]);
  }, 60_000);
});

/** t/2177 S2-3 (Platform Architect p/494#30), the guard's second half: an address built from the page's origin by hand. `absolutePageAddress` (lib/siteAddress.ts) is the one
 *  place that reads `location.origin`; the other reads below are listed with the reason, and the list only shrinks. */
const ORIGIN_READ = /\b(?:window\.)?location\.(?:origin|pathname)\b/g; // t/2177 S2-4: `pathname` too: routing reads the path through `pagePath()`
const ORIGIN_ALLOWED: Record<string, string> = {
  'lib/siteAddress.ts': 'the helper itself',
  'bridge/communityAskSubmit.ts': 'resolves the SERVER\'s own relative review link against this origin and refuses any other origin (t/933); not an address the client builds',
  'lib/flightRecorderInit.ts': 'a same-origin comparison in a DEV-only source-map reader, not an address',
};

function originReads(src: string): number {
  return (src.match(ORIGIN_READ) ?? []).length;
}

describe('no address is built from location.origin outside the helper (t/2177 S2-3)', () => {
  const found: Record<string, number> = {};
  for (const file of sourceFiles(RENDERER)) {
    const n = originReads(stripComments(readFileSync(file, 'utf-8')));
    if (n > 0) found[relative(RENDERER, file).split(sep).join('/')] = n;
  }

  it('only the helper and the listed files read the page origin', () => {
    const unlisted = Object.keys(found).filter(f => ORIGIN_ALLOWED[f] === undefined);
    expect(unlisted, 'use absolutePageAddress(path) from renderer/lib/siteAddress.ts, or list the file in ORIGIN_ALLOWED with the reason').toEqual([]);
  });

  it('every listed file still reads it (the list only shrinks)', () => {
    expect(Object.keys(ORIGIN_ALLOWED).filter(f => found[f] === undefined), 'remove these from ORIGIN_ALLOWED').toEqual([]);
  });

  it('the pattern sees both spellings and ignores a longer name', () => {
    expect(originReads('a = location.origin; b = window.location.origin;')).toBe(2);
    expect(originReads('x = myLocation.origin; y = location.originalUrl;')).toBe(0);
  });
});

describe('the scanner itself', () => {
  it('reads fetch, sendBeacon, window.open and the WebSocket constructors, with their first argument', () => {
    const src = "fetch(pageAddress('/api/x'), withClientBuild({}));\nnavigator.sendBeacon('/api/b', blob);\nwindow.open(`/api/v/${f}`, '_blank');\nnew WebSocket(`${p}//h/ws/e`);\nfetch(url, { a: (1, 2) });";
    const calls = sinkCalls(src);
    expect(calls.map(c => c.kind)).toEqual(['fetch', 'navigator.sendBeacon', 'window.open', 'new WebSocket', 'fetch']);
    expect(calls.map(c => c.first)).toEqual(["pageAddress('/api/x')", "'/api/b'", '`/api/v/${f}`', '`${p}//h/ws/e`', 'url']);
    expect(HELPER.test(calls[0].first)).toBe(true);
    expect(HELPER.test(calls[1].first)).toBe(false);
  });

  it('finds an address literal held directly in an href or a location assignment, and not the helper form', () => {
    expect(bareAddressAttributes('<a href="/api/auth/fresh-login/github">x</a>')).toHaveLength(1);
    expect(bareAddressAttributes('<a href={`/api/auth/fresh-login/${id}`}>x</a>')).toHaveLength(1);
    expect(bareAddressAttributes("<a href={pageAddress('/api/auth/logout')}>x</a>")).toEqual([]);
    expect(bareAddressAttributes('window.location.href = `/api/flight-recorder/view/${f}`;')).toHaveLength(1);
    expect(bareAddressAttributes('window.location.href = pageAddress(`/api/flight-recorder/view/${f}`);')).toEqual([]);
    expect(bareAddressAttributes('<a href="https://example.org/api/x">x</a>')).toEqual([]);
  });

  it('history.pushState and replaceState are sinks whose address is the THIRD argument (t/2177 S2-4)', () => {
    const calls = sinkCalls("history.pushState(s, '', e.path); window.history.replaceState(null, '', pageAddress(e.path)); history.pushState({ a: (1, 2) }, '', `/x`);");
    expect(calls.map(c => c.kind)).toEqual(['history.pushState', 'history.replaceState', 'history.pushState']);
    expect(calls.map(c => c.first)).toEqual(['e.path', 'pageAddress(e.path)', '`/x`']);
    expect(calls.map(c => HELPER.test(c.first))).toEqual([false, true, false]);
  });

  it('the literal half reads /share/, /inquiries/, /community/ and /login like /api/', () => {
    expect(bareAddressAttributes('<a href="/share/oped/x">a</a>')).toHaveLength(1);
    expect(bareAddressAttributes('<a href={`/inquiries/${id}`}>a</a>')).toHaveLength(1);
    expect(bareAddressAttributes('<a href="/community/draft/d1">a</a>')).toHaveLength(1);
    expect(bareAddressAttributes('<a href="/login">a</a>')).toHaveLength(1);
    expect(bareAddressAttributes("<a href={pageAddress('/share/oped/x')}>a</a>")).toEqual([]);
    expect(bareAddressAttributes('window.location.href = `/community/draft/${id}`;')).toHaveLength(1);
  });

  it('the platform\'s Easy Auth addresses stay at the root: a literal is fine, the helper on one fails, /.auth/anonymous is ours (t/2177 S3-1)', () => {
    expect(bareAddressAttributes('<a href="/.auth/login/github">x</a>')).toEqual([]);
    expect(bareAddressAttributes('window.location.href = `/.auth/logout`;')).toEqual([]);
    expect(bareAddressAttributes('<a href="/.auth/anonymous">x</a>')).toHaveLength(1);
    expect(PLATFORM_AUTH.test("'/.auth/login/google'")).toBe(true);
    expect(HELPER_ON_PLATFORM_AUTH.test("pageAddress('/.auth/login/github')")).toBe(true);
    expect(HELPER_ON_PLATFORM_AUTH.test("pageAddress('/.auth/anonymous')")).toBe(false);
  });

  it('assertion B fires on a bare /api fetch', () => {
    const [c] = sinkCalls("fetch(pageAddress('/api/x'), { method: 'POST' })");
    expect(/\/api\//.test(c.first) && !c.text.includes('withClientBuild')).toBe(true);
  });
});

describe('no XMLHttpRequest, and the added sinks (t/2177 S2-2, Platform Architect p/494#30)', () => {
  it('XMLHttpRequest stays absent from the renderer: a request made that way would bypass every address and header rule above', () => {
    const using = sourceFiles(RENDERER).filter(file => /XMLHttpRequest/.test(stripComments(readFileSync(file, 'utf-8')))).map(file => relative(RENDERER, file).split(sep).join('/'));
    expect(using).toEqual([]);
  });

  it('location.assign and location.replace are sinks, and src, action and poster attributes are read like href', () => {
    const calls = sinkCalls("loadDocument(`/api/x`); window.location.assign(`/api/x`); location.replace('/ws/y'); location.assign(pageAddress('/api/z'));");
    expect(calls.map(c => c.kind)).toEqual(['loadDocument', 'location.assign', 'location.replace', 'location.assign']);
    expect(calls.map(c => HELPER.test(c.first))).toEqual([false, false, false, true]);
    expect(bareAddressAttributes('<img src="/api/img/1" /><form action="/api/f" /><video poster={`/api/p`} />')).toHaveLength(3);
    expect(bareAddressAttributes("<img src={pageAddress('/api/img/1')} />")).toEqual([]);
  });
});
