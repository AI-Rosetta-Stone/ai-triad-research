#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/227 (follow-up of t/163): warn-only check for px font sizes in src/renderer. A px font size ignores
// the user's base text size; use rem or a var(--text-*) token. Flags:
//   - CSS:        font-size: 13px
//   - TS/TSX:     fontSize: 13   fontSize: '13px'   fontSize={13}
// Not flagged (legitimate px): SVG <text>/<tspan> sizes (chart user units) and the files in ALLOWED_FILES.
// A line carrying `px-font-ok` is skipped, for a reviewed exception in a file you own.
// Warn-only: always exits 0 and prints one WARN per finding plus the count. `--max N` exits 1 when the
// count exceeds N, for a later ratchet.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Files whose px font sizes are deliberate (canvas/terminal/chart config that takes a number). */
export const ALLOWED_FILES = new Set([
  'components/shared/TerminalPanel.tsx', // xterm's fontSize option is a pixel number
  'components/debate-workspace/TopicCritique/RadarChart.tsx', // SVG chart label, user units
]);

const CSS_PX = /font-size:\s*[0-9]*\.?[0-9]+px/;
// A bare number counts only when it is the whole value (`fontSize: 13,` / `13 }` / end of line), so
// `fontSize: 1.5 + 'rem'` isn't flagged.
const TS_PX = /fontSize(?::\s*(?:[0-9]*\.?[0-9]+\s*(?:[,}]|$)|'[0-9]*\.?[0-9]+px'|"[0-9]*\.?[0-9]+px")|=\{\s*[0-9]+\s*\})/;
const SVG_TEXT = /<(text|tspan)\b/;

/** Findings in one file's text. `rel` is the path relative to src/renderer, with forward slashes. */
export function findPxFontSizes(rel, text) {
  if (ALLOWED_FILES.has(rel)) return [];
  const isCss = rel.endsWith('.css');
  const findings = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.includes('px-font-ok')) return;
    if (isCss) {
      if (CSS_PX.test(line)) findings.push({ file: rel, line: i + 1, text: line.trim() });
    } else if (TS_PX.test(line) && !SVG_TEXT.test(line)) {
      findings.push({ file: rel, line: i + 1, text: line.trim() });
    }
  });
  return findings;
}

function walk(dir, root, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === '__fixtures__') continue;
      walk(full, root, out);
    } else if (/\.(css|tsx?)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  }
  return out;
}

/** All findings under `rendererRoot` (default: this package's src/renderer). */
export function scanRenderer(rendererRoot) {
  return walk(rendererRoot, rendererRoot, []).flatMap((rel) => findPxFontSizes(rel, fs.readFileSync(path.join(rendererRoot, rel), 'utf8')));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer');
  const findings = scanRenderer(root);
  for (const f of findings) console.log(`WARN px font size: src/renderer/${f.file}:${f.line}  ${f.text}`);
  console.log(`px font size: ${findings.length} finding(s) (warn-only; use rem or var(--text-*), t/227)`);
  const maxIdx = process.argv.indexOf('--max');
  if (maxIdx !== -1) {
    const max = Number(process.argv[maxIdx + 1]);
    if (!Number.isFinite(max)) { console.error('ERROR: --max needs a number'); process.exit(2); }
    if (findings.length > max) { console.error(`FAIL: ${findings.length} > max ${max}`); process.exit(1); }
  }
}
