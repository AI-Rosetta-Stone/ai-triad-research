// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133 (Cohesion P0-3/P0-4): shared helpers for collect / nominate / baseline. Repo glue; the general tools live in lib/.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { actionableError } from './lib/git-cochange/index.mjs';

export { actionableError };
export const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CONFIG_PATH = path.join(TOOL_DIR, 'config', 'aitriad.json');
export const DEFAULT_OUT_DIR = path.join(TOOL_DIR, '.cohesion');

export const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
export const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export const round = (x, d = 4) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

/** Recursively sorts object keys so JSON output never depends on insertion order. Arrays keep their order. */
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}
export const toJson = (value, pretty = false) => `${JSON.stringify(canonical(value), null, pretty ? 2 : 0)}\n`;

/** A warning sink: records the line and writes `WARN cohesion: ...` to stderr. Every skipped or unparsable file goes through one. */
export function makeWarn(sink = [], quiet = false) {
  const warn = (message) => { sink.push(message); if (!quiet) process.stderr.write(`WARN cohesion: ${message}\n`); };
  warn.sink = sink;
  return warn;
}

export function readJson(file, goal) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
    throw actionableError({ goal, problem: `cannot read ${file}: ${err.message}`, location: file, nextSteps: ['Run the earlier stage first (collect.mjs, then nominate.mjs)', 'Check the --signals / --out-dir path'] });
  }
  try { return JSON.parse(text); } catch (err) {
    throw actionableError({ goal, problem: `${file} is not valid JSON: ${err.message}`, location: file, nextSteps: ['Delete the file and run the stage that writes it again'] });
  }
}

export function loadConfig(file = DEFAULT_CONFIG_PATH) {
  const text = fs.readFileSync(file, 'utf8');
  return { config: JSON.parse(text), configSha: sha256(text.replace(/\r\n/g, '\n')).slice(0, 16) };
}

/**
 * The checkout whose taxonomy-editor/node_modules holds eslint and typescript-eslint (measure.mjs loads the parser from there).
 * A worktree has no node_modules of its own, so the main checkout (parent of the git common dir) is tried next.
 * AITRIAD_TOOLS_ROOT overrides. Throws an ActionableError when none has it.
 */
export function resolveToolsRoot(repo, git) {
  const has = (root) => fs.existsSync(path.join(root, 'taxonomy-editor', 'node_modules', 'typescript-eslint', 'package.json'));
  const tried = [];
  const add = (p) => { if (p && !tried.includes(path.resolve(p))) tried.push(path.resolve(p)); };
  add(process.env.AITRIAD_TOOLS_ROOT);
  add(repo);
  try { add(path.dirname(path.resolve(repo, git(repo, ['rev-parse', '--git-common-dir']).trim()))); } catch { /* not a worktree; the other candidates stand */ }
  const found = tried.find(has);
  if (found) return found;
  throw actionableError({
    goal: 'Find the checkout that has taxonomy-editor/node_modules (the TypeScript parser measure.mjs uses)',
    problem: `typescript-eslint is not installed under any of: ${tried.join(', ')}`,
    location: 'operations/devops/cohesion/util.mjs resolveToolsRoot',
    nextSteps: ['Run `pnpm install --frozen-lockfile --filter taxonomy-editor` in the checkout', 'Or set AITRIAD_TOOLS_ROOT to a checkout that has it'],
  });
}
