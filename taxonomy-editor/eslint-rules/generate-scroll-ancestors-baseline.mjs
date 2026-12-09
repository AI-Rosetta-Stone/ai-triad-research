// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Regenerates eslint-rules/scroll-ancestors-baseline.json (t/1689): per-file counts of what local/no-scroll-ancestors reports in
// bootstrap mode, using the rule's own scrollAncestorKind() so the generator and the rule cannot disagree.
// Run from taxonomy-editor/:  node eslint-rules/generate-scroll-ancestors-baseline.mjs   (add --check to fail when the file is stale)

import { readdirSync, readFileSync, writeFileSync } from 'fs';
import { join, relative } from 'path';
import tseslint from 'typescript-eslint';
import { PACKAGE_ROOT, scrollAncestorKind } from './no-scroll-ancestors.js';

const SCAN_DIR = 'src/renderer';
// `--baseline=<path>` points --check (or the write) at another file; the test uses it to prove a stale baseline fails.
const baselineArg = process.argv.find((a) => a.startsWith('--baseline='));
const OUT = baselineArg ? baselineArg.slice('--baseline='.length) : join(PACKAGE_ROOT, 'eslint-rules/scroll-ancestors-baseline.json');
const TEST_FILE = /(\.test\.tsx?|\.spec\.tsx?)$|[\\/]__tests__[\\/]/;

/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') && !TEST_FILE.test(p) ? [p] : [];
  });
}

/** @param {any} node @param {(n: any) => void} visit */
function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue;
    const v = node[key];
    if (Array.isArray(v)) v.forEach((c) => walk(c, visit));
    else if (v && typeof v.type === 'string') walk(v, visit);
  }
}

/** @param {string} file */
export function countInFile(file) {
  const { ast } = tseslint.parser.parseForESLint(readFileSync(file, 'utf-8'), { ecmaVersion: 2022, sourceType: 'module', ecmaFeatures: { jsx: true }, filePath: file });
  let n = 0;
  walk(ast, (node) => { if (node.type === 'CallExpression' && scrollAncestorKind(node)) n++; });
  return n;
}

/** @returns {Record<string, number>} */
export function buildBaseline() {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const f of sourceFiles(join(PACKAGE_ROOT, SCAN_DIR)).sort()) {
    const n = countInFile(f);
    if (n > 0) counts[relative(PACKAGE_ROOT, f).replace(/\\/g, '/')] = n;
  }
  return counts;
}

if (process.argv[1] && process.argv[1].endsWith('generate-scroll-ancestors-baseline.mjs')) {
  const counts = buildBaseline();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const text = JSON.stringify({ __meta__: { rule: 'local/no-scroll-ancestors', scan: [SCAN_DIR], total, files: Object.keys(counts).length }, ...counts }, null, 2) + '\n';
  if (process.argv.includes('--check')) {
    const current = readFileSync(OUT, 'utf-8').replace(/\r\n/g, '\n');
    if (current !== text) { console.error('scroll-ancestors-baseline.json is stale: regenerate it'); process.exit(1); }
    console.log(`baseline is current (${total} in ${Object.keys(counts).length} files)`);
  } else {
    writeFileSync(OUT, text);
    console.log(`wrote ${OUT}: ${total} in ${Object.keys(counts).length} files`);
  }
}
