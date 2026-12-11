// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Prompt parity harness (t/1952, phase 0 of the platform separation, t/1931).
 *
 * Every later phase is proved by showing that the prompts sent for the AI topic did not change, character for character. A case renders one
 * prompt builder (or one prompt constant) for fixed AI inputs; its output is compared with a committed snapshot file. A mismatch names the prompt
 * and shows the first position where the text differs.
 *
 * Case keys are `<module>.<export>` or `<module>.<export>@<variant>` (a camp, a flag). The snapshot of a key lives in
 * `promptParity/snapshots/<module>/<export>[@<variant>].txt`.
 *
 * Updating snapshots is a deliberate act (a prompt was changed on purpose): `UPDATE_PROMPT_PARITY=1 npx vitest run promptParity`, then review the diff.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** One case renders one prompt. It returns text, or a value that `serialise` turns into text (an envelope, a record). */
export type PromptCase = () => unknown;
export type CaseMap = Record<string, PromptCase>;

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SNAPSHOT_DIR = path.join(HERE, 'snapshots');

/** Text of a rendered value. Text stays as it is; an object of text fields (a prompt envelope) becomes one `=== name ===` section per field. */
export function serialise(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    // An envelope is mostly text layers plus a small `meta` object: the text stays readable, the rest is shown as JSON.
    if (entries.length > 0 && entries.some(([, v]) => typeof v === 'string')) {
      return entries.map(([k, v]) => (typeof v === 'string' ? `=== ${k} ===\n${v}` : `=== ${k} (json) ===\n${JSON.stringify(v, null, 2)}`)).join('\n');
    }
  }
  return JSON.stringify(value, null, 2) ?? String(value);
}

export function snapshotPath(key: string, dir: string = SNAPSHOT_DIR): string {
  const at = key.indexOf('.');
  const mod = key.slice(0, at);
  const rest = key.slice(at + 1);
  return path.join(dir, mod, `${rest}.txt`);
}

export interface FirstDiff { index: number; line: number; column: number; expected: string; actual: string }

/** The first position where two texts differ, with a little text around it; null when equal. */
export function firstDifference(expected: string, actual: string): FirstDiff | null {
  if (expected === actual) return null;
  const n = Math.min(expected.length, actual.length);
  let i = 0;
  while (i < n && expected.charCodeAt(i) === actual.charCodeAt(i)) i++;
  const before = expected.slice(0, i);
  const line = before.split('\n').length;
  const column = i - (before.lastIndexOf('\n') + 1) + 1;
  const around = (s: string) => JSON.stringify(s.slice(Math.max(0, i - 30), i + 50));
  return { index: i, line, column, expected: around(expected), actual: around(actual) };
}

export type CompareResult = { ok: true } | { ok: false; message: string };

/** Line endings are never part of a prompt's meaning and differ by checkout; the snapshot is compared with LF. */
const lf = (s: string): string => s.replace(/\r\n/g, '\n');

/** `dir` is the snapshot folder: the committed one, or a temporary one in the harness's own tests. */
export function compareToSnapshot(key: string, rendered: string, dir: string = SNAPSHOT_DIR): CompareResult {
  const file = snapshotPath(key, dir);
  if (process.env.UPDATE_PROMPT_PARITY === '1') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rendered, 'utf8');
    return { ok: true };
  }
  if (!fs.existsSync(file)) {
    return { ok: false, message: `${key}: no committed snapshot (${path.relative(HERE, file)}). Run UPDATE_PROMPT_PARITY=1 npx vitest run promptParity once and review the new file.` };
  }
  const expected = lf(fs.readFileSync(file, 'utf8'));
  const diff = firstDifference(expected, lf(rendered));
  if (!diff) return { ok: true };
  return {
    ok: false,
    message: `${key}: the prompt changed. First difference at character ${diff.index} (line ${diff.line}, column ${diff.column}; snapshot ${expected.length} characters, now ${lf(rendered).length}).\n  snapshot: ${diff.expected}\n  now:      ${diff.actual}`,
  };
}

/** Snapshot files on disk, as case keys, so a stale snapshot (its case was deleted) can be reported. */
export function snapshotKeysOnDisk(root: string = SNAPSHOT_DIR): string[] {
  if (!fs.existsSync(root)) return [];
  const keys: string[] = [];
  for (const mod of fs.readdirSync(root)) {
    const dir = path.join(root, mod);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.txt')) keys.push(`${mod}.${f.slice(0, -4)}`);
  }
  return keys.sort();
}
