// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Counts AI camp literals per platform TypeScript file and writes lib/eslint-rules/camp-literal-baseline.json (t/1955).
// Uses the rule's own campLiteralKind(), so the baseline and local/no-camp-literal cannot disagree.
// Counting mode: nothing reads the baseline yet. Run from the repo root or lib/:
//   node lib/eslint-rules/generate-camp-literal-baseline.mjs            write the baseline
//   node lib/eslint-rules/generate-camp-literal-baseline.mjs --check    print the totals only
//   node lib/eslint-rules/generate-camp-literal-baseline.mjs --sites    print every site (file:line:kind:text) as JSON lines

import { readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import tseslint from 'typescript-eslint';
import { campLiteralKind } from './no-camp-literal.js';
import { baselineKey, REPO_ROOT } from './no-bare-throw.js';

/** The areas t/1955 covers. `lib` also holds lib/debate and the other shared modules. */
export const AREAS = ['lib', 'taxonomy-editor', 'summary-viewer', 'poviewer', 'workflow-app'];
// Not platform source: dependencies, build output, tests, fixtures and snapshots (their camp names are test data).
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.vite', '__tests__', '__fixtures__', '__snapshots__', 'fixtures', 'tests', 'e2e']);
const isSource = (f) => /\.(ts|tsx)$/.test(f) && !/\.d\.ts$/.test(f) && !/\.(test|spec)\.(ts|tsx)$/.test(f);

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) yield* walk(join(dir, e.name)); }
    else if (isSource(e.name)) yield join(dir, e.name);
  }
}

/**
 * The camp-literal sites in source text.
 * @returns {{ line: number, kind: 'name' | 'file' | 'prefix', text: string }[]}
 */
export function findCampLiterals(source, fileName = 'file.ts') {
  const { ast } = tseslint.parser.parseForESLint(source, { ecmaFeatures: { jsx: fileName.endsWith('.tsx') }, sourceType: 'module', jsx: fileName.endsWith('.tsx') });
  const sites = [];
  const visit = (node, parent) => {
    if (!node || typeof node.type !== 'string') return;
    const kind = campLiteralKind(node, parent);
    if (kind) {
      const text = node.type === 'Identifier' ? node.name : source.slice(node.range[0], node.range[1]);
      sites.push({ line: node.loc.start.line, kind, text: text.replace(/\s+/g, ' ').slice(0, 120) });
    }
    for (const k of Object.keys(node)) {
      if (k === 'parent' || k === 'loc' || k === 'range' || k === 'tokens' || k === 'comments') continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach((x) => visit(x, node));
      else if (v && typeof v === 'object') visit(v, node);
    }
  };
  visit(ast, null);
  return sites;
}

/** Every file's sites. @returns {Record<string, ReturnType<typeof findCampLiterals>>} keyed by repo-relative path, sorted. */
export function scanTree(areas = AREAS) {
  const out = {};
  for (const area of areas) {
    for (const file of walk(join(REPO_ROOT, area))) {
      let sites;
      try { sites = findCampLiterals(readFileSync(file, 'utf-8'), file); } catch (err) {
        console.warn(`WARN: camp-literal scan skipped ${baselineKey(file)} (parse error: ${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      if (sites.length > 0) out[baselineKey(file)] = sites;
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

export function summarize(tree) {
  const byArea = {};
  const byKind = { name: 0, file: 0, prefix: 0 };
  let total = 0;
  for (const [file, sites] of Object.entries(tree)) {
    const area = file.split('/')[0];
    byArea[area] ??= { sites: 0, files: 0, name: 0, file: 0, prefix: 0 };
    byArea[area].files++;
    for (const s of sites) { byArea[area].sites++; byArea[area][s.kind]++; byKind[s.kind]++; total++; }
  }
  return { total, files: Object.keys(tree).length, byKind, byArea };
}

if (process.argv[1] && process.argv[1].endsWith('generate-camp-literal-baseline.mjs')) {
  const tree = scanTree();
  const summary = summarize(tree);
  if (process.argv.includes('--sites')) {
    for (const [file, sites] of Object.entries(tree)) for (const s of sites) console.log(JSON.stringify({ file, ...s }));
  } else if (process.argv.includes('--check')) console.log(JSON.stringify(summary, null, 2));
  else {
    const files = Object.fromEntries(Object.entries(tree).map(([f, s]) => [f, s.length]));
    const out = { __meta__: { rule: 'local/no-camp-literal', mode: 'counting', scan: AREAS, ...summary }, ...files };
    writeFileSync(join(REPO_ROOT, 'lib/eslint-rules/camp-literal-baseline.json'), JSON.stringify(out, null, 2) + '\n');
    console.log(`wrote camp-literal-baseline.json: ${summary.total} sites in ${summary.files} files`);
  }
}
