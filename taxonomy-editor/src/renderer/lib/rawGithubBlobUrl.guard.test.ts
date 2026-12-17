// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2479 (t/2477, one doc-link style): a link to a repo doc is the shared DocLink (`docPath`, components/shared/TheoryLink.tsx), never a raw GitHub blob or tree URL written
// into a component: a hand-written address drifts from the spec (docs/ux/doc-links.md), skips the "opens on GitHub in your browser" cue and the bridge's external open, and breaks
// when the repo moves. This scans the renderer's source for such a URL. A file that must keep one is listed WITH the reason, and the list only shrinks (a stale entry fails).
// It goes LAST on feat/t2477-one-doc-link, after every owner has converted theirs.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve, relative, sep } from 'path';

const RENDERER = resolve(__dirname, '..');
const RAW_GITHUB_DOC = /github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:blob|tree)\//;

/** `file` -> why it still holds a raw repo URL. */
const ALLOWED: Record<string, string> = {
  'components/shared/TheoryLink.tsx': 'the one place a doc address is BUILT (buildDocUrl), from docPath + anchor',
  'components/debate-workspace/howTheoryDoc.ts': 'DebateWorkspace\'s t/2480: REPO_BLOB_URL for the debate How view\'s own theory-doc links; converts to docPath there, then this entry goes',
  'components/debate-workspace/StatementCard.tsx': 'DebateWorkspace\'s t/2480: VOCAB_SPEC_URL; converts to docPath there, then this entry goes',
  'components/home/HomeSections.tsx': 'the home footer\'s DocLink to the docs FOLDER (a tree URL, not a doc file) uses DocLink\'s `url` form, because docPath builds a /blob/ address (Design p/25#1228)',
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '__tests__') sourceFiles(p, out); continue; }
    if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/** Comments removed (a URL in prose, such as this file's own header, is not a link). */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
}

function scan(): { holders: string[] } {
  const holders: string[] = [];
  for (const file of sourceFiles(RENDERER)) {
    if (RAW_GITHUB_DOC.test(stripComments(readFileSync(file, 'utf-8')))) holders.push(relative(RENDERER, file).split(sep).join('/'));
  }
  return { holders };
}

describe('no raw GitHub blob or tree URL in a renderer component (t/2479)', () => {
  const { holders } = scan();

  it('every repo doc link is a DocLink with a docPath, except the listed files', () => {
    const unlisted = holders.filter(f => ALLOWED[f] === undefined);
    expect(unlisted, 'use <DocLink docPath="docs/..." text="..." /> (components/shared/TheoryLink.tsx), or list the file in ALLOWED with the reason').toEqual([]);
  });

  it('every listed exception still holds one (the list only shrinks)', () => {
    expect(Object.keys(ALLOWED).filter(f => !holders.includes(f)), 'remove these from ALLOWED').toEqual([]);
  });

  it('the pattern sees blob and tree addresses and ignores other github.com links', () => {
    expect(RAW_GITHUB_DOC.test('https://github.com/AI-Rosetta-Stone/ai-triad-research/blob/main/docs/x.md')).toBe(true);
    expect(RAW_GITHUB_DOC.test('https://github.com/AI-Rosetta-Stone/ai-triad-research/tree/main/docs')).toBe(true);
    expect(RAW_GITHUB_DOC.test('https://github.com/AI-Rosetta-Stone/ai-triad-data')).toBe(false);
    expect(RAW_GITHUB_DOC.test('https://github.com/settings/applications/new')).toBe(false);
  });
});
