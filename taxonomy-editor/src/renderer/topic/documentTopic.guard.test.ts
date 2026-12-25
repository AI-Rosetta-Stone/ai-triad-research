// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2a (TL ruling p/471#284 conditions 2 and 3; PA t/1970#23 rules 3, 5 and 6): who may touch the document topic.
//  - bindDocumentTopic is called by the entry point (renderer/index.tsx) and by nothing else.
//  - documentTopic() is called only by the files listed below (store actions and other non-React code no caller can hand a topic to).
//    The list can only be argued, not grown silently: adding a file means editing this test in the same change, where the reviewer sees it.
//  - BUILTIN_AI_CONTEXT is imported only by the entry point and the test helper that stands for it. No store imports or holds the built-in topic.
//  - The entry point binds and fills the provider with the same object.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';

const RENDERER = resolve(__dirname, '..');

/** Non-test renderer files that may call documentTopic(). Keep each with its reason. */
const MAY_READ_DOCUMENT_TOPIC: Record<string, string> = {
  'topic/documentTopic.ts': 'the module itself',
  'hooks/useTaxonomyStore/slices/taxonomyDataSlice.ts': 'the store action loadAll reads the camps to load at call time (S2a; no caller can hand it a topic: five callers are inside other stores)',
  'hooks/useTaxonomyStore/slices/reloadKeepingEdits.ts': 'the store action reloadKeepingEdits reads the camps to reload at call time (S2a)',
  'lib/flightRecorderInit.ts': 'the dump context counts the loaded nodes per camp of the document topic, at dump time (S2a item 4; wrapped in the context provider try, so an unbound topic cannot break a dump)',
  'hooks/useTaxonomyStore/campFiles.ts': 'camp accessors use the store keys after initialization and the bound topic before it (t/2674)',
  'hooks/useDebateStore/shared/storeTopic.ts': 'the debate store one topic accessor: its actions read the domain phrase and the camps through it, at call time (t/2797, t/2778)',
  'topic/rememberedState.ts': 'storage keys are built at call time from the bound topic (t/3151)',
  'hooks/useChatStore.ts': 'the chat turn passes the open topic\'s camps to the prompt, from a store action no component can hand a topic (t/3338)',
};

/** Non-test renderer files that may import ANYTHING from the binding module (PA, p/494#67: an alias or a passed reference is caught by the import, not only by a `documentTopic(` call). */
const MAY_IMPORT_BINDING: Record<string, string> = {
  'index.tsx': 'the entry point binds (bindDocumentTopic)',
  'test-setup.ts': 'the test environment stands for the entry point: it binds the built-in topic once per test file',
  'hooks/useTaxonomyStore/slices/taxonomyDataSlice.ts': 'reads documentTopic() inside loadAll',
  'hooks/useTaxonomyStore/slices/reloadKeepingEdits.ts': 'reads documentTopic() inside the reload action',
  'lib/flightRecorderInit.ts': 'reads documentTopic() when the dump context is built',
  'hooks/useTaxonomyStore/campFiles.ts': 'camp accessors read the bound topic before setCampKeys initializes the store (t/2674)',
  'hooks/useDebateStore/shared/storeTopic.ts': 'the debate store one topic accessor reads documentTopic() for its actions (t/2778)',
  'topic/rememberedState.ts': 'storage keys are built at call time from the bound topic (t/3151)',
  'hooks/useChatStore.ts': 'reads documentTopic() for the chat turn (t/3338)',
};

/** Non-test renderer files that may import BUILTIN_AI_CONTEXT. */
const MAY_NAME_BUILTIN: Record<string, string> = {
  'index.tsx': 'the entry point fills the provider and binds the document',
  'topic/testing.tsx': 'the test helper that stands for the entry point',
  'topic/entryTopic.ts': 'the entry-point topic resolver keeps the built-in AI context for the default topic only (t/2604)',
  'test-setup.ts': 'the test environment binds the built-in topic as the entry point does',
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !/\.typecheck\.ts$/.test(name)) out.push(full);
  }
  return out;
}

/** Source without comments, so a comment that names a function is not a call. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const rel = (f: string): string => f.slice(RENDERER.length + 1).split('\\').join('/');
const files = sourceFiles(RENDERER).map(f => ({ path: rel(f), text: code(readFileSync(f, 'utf-8')) }));

describe('who may use the document topic (t/1970 S2a)', () => {
  it('only the entry point binds it', () => {
    const binders = files.filter(f => /\bbindDocumentTopic\s*\(/.test(f.text) && f.path !== 'topic/documentTopic.ts').map(f => f.path);
    expect(binders).toEqual(['index.tsx', 'test-setup.ts']);
  }, 60_000);

  it('documentTopic() is called only by the listed files', () => {
    const readers = files.filter(f => /\bdocumentTopic\s*\(/.test(f.text)).map(f => f.path).sort();
    expect(readers).toEqual(Object.keys(MAY_READ_DOCUMENT_TOPIC).sort());
  }, 60_000);

  it('no file reaches the binding module by a dynamic import() or a require (PA p/494#69: the import test above would not see it)', () => {
    const dynamic = files.filter(f => /(?:import|require)\s*\(\s*['"][^'"]*documentTopic['"]/.test(f.text)).map(f => f.path);
    expect(dynamic).toEqual([]);
  }, 60_000);

  it('only the listed files import from the binding module (an alias or a passed reference would still need the import)', () => {
    const importers = files.filter(f => /from\s+['"][^'"]*documentTopic['"]/.test(f.text)).map(f => f.path).sort();
    expect(importers).toEqual(Object.keys(MAY_IMPORT_BINDING).sort());
  }, 60_000);

  it('no non-test file names resetDocumentTopicForTests (it is for tests only; the module defines it and test-setup.ts restores the binding with it)', () => {
    const users = files.filter(f => /resetDocumentTopicForTests/.test(f.text) && f.path !== 'topic/documentTopic.ts' && f.path !== 'test-setup.ts').map(f => f.path); // test-setup.ts restores the built-in binding after each test (PA p/494#71)
    expect(users).toEqual([]);
  }, 60_000);

  it('no component reads the document topic: a .tsx file other than the entry point never calls documentTopic()', () => {
    const components = files.filter(f => f.path.endsWith('.tsx') && /\bdocumentTopic\s*\(/.test(f.text)).map(f => f.path);
    expect(components).toEqual([]);
  }, 60_000);

  it('BUILTIN_AI_CONTEXT is imported only by the entry point and the test helper', () => {
    const named = files.filter(f => /import[^;]*\bBUILTIN_AI_CONTEXT\b[^;]*from/.test(f.text)).map(f => f.path).sort();
    expect(named).toEqual(Object.keys(MAY_NAME_BUILTIN).sort());
  }, 60_000);

  it('the entry point binds and fills the provider with the same object', () => {
    const entry = files.find(f => f.path === 'index.tsx')!.text;
    expect(entry).toMatch(/bindDocumentTopic\(resolvedTopic.context\)/);
    expect(entry).toMatch(/<TopicProvider topic=\{resolvedTopic.context\}>/);
    expect(entry).toMatch(/setCampKeys\(resolvedTopic.context.campKeys\)/);
    expect(entry.indexOf('bindDocumentTopic(resolvedTopic.context)')).toBeLessThan(entry.indexOf('setCampKeys(resolvedTopic.context.campKeys)'));
    expect(entry.indexOf('setCampKeys(resolvedTopic.context.campKeys)')).toBeLessThan(entry.lastIndexOf('createRoot('));
  });

  it('the list entries all exist (a stale entry would hide a removed file)', () => {
    const present = new Set(files.map(f => f.path));
    for (const p of [...Object.keys(MAY_READ_DOCUMENT_TOPIC), ...Object.keys(MAY_NAME_BUILTIN), ...Object.keys(MAY_IMPORT_BINDING)]) expect(present.has(p), p).toBe(true);
  });
});
