// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

// t/2829, D-232 (PI, 2026-12-22): the product is 'Rosetta Stone', one constant (lib/electron-shared/productName.ts). This guard keeps the retired names out of the non-test
// source of lib, taxonomy-editor/src and the renderer's index.html: 'AI Rosetta Stone' and 'Welcome to AI Triad' appear nowhere, and 'AI Triad Research' appears only
// where it names the research project (ALLOWED, each with its reason). PENDING lists the files other owners still have to change (the siblings of t/2829); each sibling
// removes its own lines, so the lists only shrink: a PENDING entry whose file no longer holds the name fails.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOTS = ['lib', 'taxonomy-editor/src', 'taxonomy-editor/src/renderer/index.html'];
const SOURCE = /\.(ts|tsx|mjs|html)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', '.worktrees', 'dist', 'out', 'coverage', '__tests__', '__fixtures__', 'fixtures', 'snapshots']);
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mjs)$/;
const RETIRED = ['AI Rosetta Stone', 'Welcome to AI Triad'] as const;
const RESEARCH = 'AI Triad Research';

/** 'AI Triad Research' where it names the research project: stays by D-232. */
const ALLOWED: Readonly<Record<string, string>> = {
  'lib/electron-shared/productName.ts': 'its comment names the retired forms on purpose',
  'lib/sourceIndex/types.ts': "the snapshot file's header names the research project (t/2829, not in scope)",
  'lib/debate/researchBrief.ts': "the brief's provenance sentence is prompt text (3 B, t/2767); Debate Engine's sibling ticket",
  'lib/electron-shared/introCopy.ts': 'INTRO_EYEBROW is the research project; no screen shows it (t/4632); Design decides whether it stays',
  'taxonomy-editor/src/renderer/components/home/HomeSections.tsx': 'the footer credit names the research project with its institution',
};

/** Other owners' files that still carry a retired name (the siblings of t/2829). Delete a file's line when its sibling lands; never add one. */
const PENDING: readonly string[] = [
  'taxonomy-editor/src/main/main.ts',
  'taxonomy-editor/src/renderer/App.tsx',
  'taxonomy-editor/src/renderer/components/PublicInquiryShareContent.tsx',
  'taxonomy-editor/src/renderer/components/PublicOpEdIndexView.tsx',
  'taxonomy-editor/src/renderer/components/PublicOpEdView.tsx',
  'taxonomy-editor/src/renderer/components/PublicPovView.tsx',
  'taxonomy-editor/src/renderer/components/settings/FirstRunDialog.tsx',
  'taxonomy-editor/src/renderer/components/settings/HelpDialog.tsx',
  'taxonomy-editor/src/renderer/components/shared/HamburgerMenu.tsx',
  'taxonomy-editor/src/renderer/index.html',
  'taxonomy-editor/src/server/llmsTxt.ts',
  'taxonomy-editor/src/server/loginPage.ts',
];

function walk(rel: string, out: string[]): void {
  const full = path.join(REPO, rel);
  if (!fs.existsSync(full)) return;
  if (fs.statSync(full).isFile()) { if (SOURCE.test(full)) out.push(rel); return; }
  for (const e of fs.readdirSync(full, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const child = `${rel}/${e.name}`;
    if (e.isDirectory()) walk(child, out);
    else if (SOURCE.test(e.name) && !TEST_FILE.test(e.name)) out.push(child);
  }
}
const files = [...new Set(ROOTS.flatMap((r) => { const o: string[] = []; walk(r, o); return o; }))];
const text = (f: string): string => fs.readFileSync(path.join(REPO, f), 'utf8');
const holdsRetired = (f: string): boolean => RETIRED.some((n) => text(f).includes(n)) || (!(f in ALLOWED) && text(f).includes(RESEARCH));

describe('the product name guard (D-232, t/2829)', () => {
  it('scans the source of lib, taxonomy-editor/src and index.html', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files).toContain('taxonomy-editor/src/renderer/index.html');
  });
  it('a retired name or an unlisted use of "AI Triad Research" is only in a file on PENDING', () => {
    const offenders = files.filter((f) => holdsRetired(f) && !PENDING.includes(f));
    expect(offenders, 'use PRODUCT_NAME (lib/electron-shared/productName.ts); "AI Triad Research" only for the research project, with a reason in ALLOWED').toEqual([]);
  });
  it('a PENDING file that no longer holds a retired name is removed from the list (it only shrinks)', () => {
    expect(PENDING.filter((f) => !files.includes(f) || !holdsRetired(f))).toEqual([]);
  });
  it('every ALLOWED file exists, holds "AI Triad Research", and has a reason', () => {
    for (const [f, why] of Object.entries(ALLOWED)) {
      expect(files, f).toContain(f);
      expect(text(f), f).toContain(RESEARCH);
      expect(why.length, f).toBeGreaterThan(10);
    }
  });
  it('Shared Lib\'s own files are clean: nothing under lib/ is on PENDING except the files named in ALLOWED', () => {
    expect(PENDING.filter((f) => f.startsWith('lib/'))).toEqual([]);
  });
});
