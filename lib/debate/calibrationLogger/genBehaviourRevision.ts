// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Build-time generator: compute behaviour_revision and write behaviourRevision.generated.ts.
 *
 * Run via:  npm run gen:behaviour-revision
 *
 * behaviour_revision = first 12 hex chars of SHA-256 over all declared behaviour-bearing
 * source files (see behaviourRevisionFiles.ts), after normalizing each file (TypeScript: strip
 * comments and collapse whitespace runs; JSON: canonical key order, no whitespace), then sorting paths and
 * concatenating. This produces a stable hash that changes exactly when behaviour changes.
 *
 * The generated constant is imported at runtime by io.ts — no file I/O at log time, which
 * means it works identically in the hosted server/Azure build where source files are absent.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { getBehaviourFiles } from './behaviourRevisionFiles.js';
import { PLAIN_REVISION, REVISION_FORM } from './revisionForm.js';

export { PLAIN_REVISION, REVISION_FORM };

const thisDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Normalize TypeScript source for stable hashing: strip comments, collapse whitespace.
 * Uses the TypeScript scanner so that `//` inside string or template literals is preserved
 * as code, not stripped as a comment (t/4205).
 */
export function normalizeSource(source: string): string {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    source,
  );
  let result = '';
  // Open `${` substitutions, each with its own brace depth. The bare scanner reads the `}` that closes one as a
  // plain brace, so the closing backtick would open a new literal and swallow any comment after it (t/2928).
  const substitutions: number[] = [];
  let tok = scanner.scan();
  while (tok !== ts.SyntaxKind.EndOfFileToken) {
    const top = substitutions.length - 1;
    if (tok === ts.SyntaxKind.TemplateHead) substitutions.push(0);
    else if (top >= 0 && tok === ts.SyntaxKind.OpenBraceToken) substitutions[top]++;
    else if (top >= 0 && tok === ts.SyntaxKind.CloseBraceToken) {
      if (substitutions[top] > 0) substitutions[top]--;
      else {
        tok = scanner.reScanTemplateToken(false);
        if (tok === ts.SyntaxKind.TemplateTail) substitutions.pop();
      }
    }
    if (
      tok === ts.SyntaxKind.SingleLineCommentTrivia ||
      tok === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      result += ' ';
    } else {
      result += scanner.getTokenText();
    }
    tok = scanner.scan();
  }
  return result.replace(/\s+/g, ' ').trim();
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as object).sort().map(k => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/**
 * Canonicalise JSON for stable hashing (t/1419): parse, sort object keys at every level, no whitespace.
 * Array order is kept (it is meaningful). Throws on invalid JSON rather than hashing garbage.
 */
export function normalizeJson(source: string): string {
  return JSON.stringify(sortKeys(JSON.parse(source)));
}

/**
 * Line endings (t/2377#10): a checkout on Windows with autocrlf has CRLF where the commit has LF, and the hash must be one value for one commit on every platform.
 * Every file's text is converted (CRLF and a lone CR to LF) BEFORE the comment/whitespace normalisation, so a line ending can never reach the hash, not even inside a template literal.
 */
export function lfNormalize(source: string): string {
  return source.replace(/\r\n?/g, '\n');
}

/** Keys of calibration-config.json that only describe it. Everything else is hashed, so a new key counts unless it is added here. */
const CALIBRATION_METADATA_KEYS = new Set(['status', 'calibrated_with_prompt_version', 'argumentative_saturation_provenance', '_doc']);

/** t/2895: the calibration values change what a debate does (a flag flip must move the revision); their descriptions do not. */
function normalizeCalibrationConfig(source: string): string {
  return JSON.stringify(sortKeys(JSON.parse(source, (key, value) => (CALIBRATION_METADATA_KEYS.has(key) ? undefined : value))));
}

/** Normalize a behaviour file by type: .json is canonicalised, everything else goes through the TS scanner. Line endings are LF-normalised first. */
export function normalizeFile(file: string, source: string): string {
  const text = lfNormalize(source);
  if (path.basename(file) === 'calibration-config.json') return normalizeCalibrationConfig(text);
  return file.endsWith('.json') ? normalizeJson(text) : normalizeSource(text);
}

export type ReadText = (file: string) => string;
const readUtf8: ReadText = (f) => readFileSync(f, 'utf-8');

export function computeBehaviourRevision(files: string[], read: ReadText = readUtf8): string {
  const sorted = [...files].sort();
  const normalized = sorted.map(f => normalizeFile(f, read(f))).join('\n');
  return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

/** What the generator needs from git, injectable so no test needs a repository. `show(rel)` is HEAD's blob text for a repo-relative path, or null when HEAD has no such file. */
export interface GitReader {
  available(): boolean;
  show(relPath: string): string | null;
  /** Optional: HEAD's text for MANY paths in ONE git spawn (same order as `relPaths`, null where HEAD lacks the file). Preferred when present: 40 spawns per import cost seconds on Windows. */
  showMany?(relPaths: string[]): Array<string | null>;
}

/** PURE. Parses `git cat-file --batch` output: per object a header line `<oid> <type> <size>` (or `<name> missing`) then, for a blob, <size> bytes and a newline. */
export function parseCatFileBatch(buf: Buffer, count: number): Array<string | null> {
  const out: Array<string | null> = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) throw new Error('git cat-file --batch output ended early');
    const header = buf.subarray(pos, nl).toString('utf8').split(' ');
    if (header[header.length - 1] === 'missing') { out.push(null); pos = nl + 1; continue; }
    if (header[1] !== 'blob') { out.push(null); pos = nl + 1 + Number(header[2]) + 1; continue; }
    const size = Number(header[2]);
    out.push(buf.subarray(nl + 1, nl + 1 + size).toString('utf8'));
    pos = nl + 1 + size + 1;
  }
  return out;
}

export function defaultGit(repoRoot: string): GitReader {
  const run = (args: string[]) => spawnSync('git', ['-C', repoRoot, ...args], { windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return {
    available: () => { const r = run(['rev-parse', '--git-dir']); return !r.error && r.status === 0; },
    show: (rel) => { const r = run(['cat-file', 'blob', `HEAD:${rel}`]); return !r.error && r.status === 0 ? r.stdout : null; },
    showMany: (rels) => {
      if (!rels.length) return [];
      const r = spawnSync('git', ['-C', repoRoot, 'cat-file', '--batch'], { windowsHide: true, input: rels.map(p => `HEAD:${p}`).join('\n') + '\n', maxBuffer: 256 * 1024 * 1024 });
      if (r.error || r.status !== 0) throw new Error(`git cat-file --batch failed: ${r.error?.message ?? String(r.stderr).trim().slice(0, 200)}`);
      return parseCatFileBatch(r.stdout as Buffer, rels.length);
    },
  };
}

export type RevisionState = 'clean' | 'dirty' | 'nogit';
export interface RevisionResult { revision: string; hex: string; state: RevisionState; dirtyFiles: string[] }

/**
 * The revision of a source tree (t/2377 v4). The 12 hex is ALWAYS the hash of the working-tree bytes (LF-normalised), so two different uncommitted edits give two different values.
 * State: `clean` when every hashed file equals HEAD's blob (compared after the SAME normalisation, so a pure line-ending difference or a comment-only edit is not dirty), `dirty` when any
 * differs or HEAD does not have it (the value gets +dirty), `nogit` when git cannot be used (+nogit, so a missing git can never pass for a clean commit).
 * KNOWN LIMIT: a file that HEAD lists but the working tree no longer has is not seen, because the list is enumerated from the working tree.
 */
export function computeRevisionResult(opts: { files: string[]; repoRoot: string; git?: GitReader; read?: ReadText }): RevisionResult {
  const read = opts.read ?? readUtf8;
  const hex = computeBehaviourRevision(opts.files, read);
  const git = opts.git ?? defaultGit(opts.repoRoot);
  if (!git.available()) return { revision: `${hex}+nogit`, hex, state: 'nogit', dirtyFiles: [] };
  const dirtyFiles: string[] = [];
  const sortedFiles = [...opts.files].sort();
  const rels = sortedFiles.map(f => path.relative(opts.repoRoot, f).split(path.sep).join('/'));
  const heads = git.showMany ? git.showMany(rels) : rels.map(r => git.show(r));
  for (const [i, f] of sortedFiles.entries()) {
    const rel = rels[i];
    const head = heads[i];
    if (head === null || normalizeFile(f, head) !== normalizeFile(f, read(f))) dirtyFiles.push(rel);
  }
  return dirtyFiles.length ? { revision: `${hex}+dirty`, hex, state: 'dirty', dirtyFiles } : { revision: hex, hex, state: 'clean', dirtyFiles };
}

/** The repository root, from this file's place (lib/debate/calibrationLogger). */
export const repoRootOfThisFile = (): string => path.resolve(thisDir, '..', '..', '..');

export interface CliDeps {
  files?: string[];
  repoRoot?: string;
  git?: GitReader;
  read?: ReadText;
  write?: (file: string, text: string) => void;
  log?: (s: string) => void;
  err?: (s: string) => void;
}

export function generatedFileText(revision: string, fileCount: number): string {
  return [
    '// AUTO-GENERATED — do not edit by hand.',
    '// Run `npm run gen:behaviour-revision` to regenerate.',
    '// Source: lib/debate/calibrationLogger/genBehaviourRevision.ts',
    '',
    `// Files hashed: ${fileCount} (see behaviourRevisionFiles.ts)`,
    `export const BEHAVIOUR_REVISION = '${revision}';`,
    '',
  ].join('\n');
}

/**
 * The generator's command line (t/2377 v4). Returns the exit code.
 *   (no flags)      the commit-time run (`npm run gen:behaviour-revision`, UNCHANGED from before t/2388): writes the PLAIN 12 hex of the working-tree bytes, whatever git says, so the committed
 *                   constant is never suffixed and `behaviourRevision.test.ts` keeps comparing plain to plain. A dirty tree is the normal state at commit time and during a merge-conflict resolution.
 *   --stamp         a local BUILD (t/2390's build:main/build:server for a developer): writes the plain, +dirty or +nogit form, so a build from an uncommitted tree can never pass for a commit's.
 *   --print         prints the 12 hex of a CLEAN tree and writes nothing; exit 1 when the tree is dirty or git is missing. CI runs this on its clean checkout and passes the value as a build arg.
 *   --expect <hex>  the image / installer build: recomputes from the bytes (no git is used or needed), REFUSES (exit 1, nothing written) when the argument is missing, is not 12 hex, or differs from the
 *                   recomputed value; otherwise writes the plain value. It never records +dirty or +nogit.
 * Any failure (a file unreadable, invalid JSON) exits 1 with the actionable text, and writes nothing.
 */
type Fail = (problem: string, next: string[]) => number;
type Emit = { log: (s: string) => void; write: (file: string, text: string) => void; fail: Fail };
const GENERATED_PATH = () => path.join(thisDir, 'behaviourRevision.generated.ts');

type Mode = 'write' | 'stamp' | 'print' | 'expect';
function parseGeneratorArgs(argv: string[]): { mode: Mode; expected?: string; bad?: string } {
  let mode: Mode = 'write';
  let expected: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--print') mode = 'print';
    else if (a === '--stamp') mode = 'stamp';
    else if (a === '--expect') { mode = 'expect'; expected = argv[i + 1]; i++; }
    else return { mode, bad: a };
  }
  return { mode, expected };
}

function runExpect(files: string[], expected: string | undefined, read: ReadText | undefined, e: Emit): number {
  if (expected === undefined || expected === '') return e.fail('--expect has no value: the build argument BEHAVIOUR_REVISION is missing or empty', ['CI computes it on its clean checkout (`gen:behaviour-revision -- --print`) and passes --build-arg BEHAVIOUR_REVISION=<12 hex>']);
  if (!PLAIN_REVISION.test(expected)) return e.fail(`--expect ${JSON.stringify(expected)} is not exactly 12 lowercase hex`, ['A shipped build accepts only a plain revision: no +dirty, no +nogit, no unknown']);
  const hex = computeBehaviourRevision(files, read);
  if (hex !== expected) return e.fail(`the build arg says ${expected} but the bytes in this build hash to ${hex}`, ['The image is being built from different files than the checkout CI computed the value on', 'Do not override: rebuild from the clean checkout']);
  e.write(GENERATED_PATH(), generatedFileText(hex, files.length));
  e.log(`behaviour_revision: ${hex} (matches the build arg)`);
  return 0;
}

function runPrintOrWrite(mode: 'write' | 'stamp' | 'print', files: string[], r: RevisionResult, e: Emit): number {
  if (mode === 'print') {
    if (r.state !== 'clean') return e.fail(`the tree is ${r.state}${r.dirtyFiles.length ? ` (${r.dirtyFiles.join(', ')})` : ''}: ${r.revision}`, ['Run this on a clean checkout of the commit being built']);
    e.log(r.hex);
    return 0;
  }
  if (mode === 'write') {
    e.write(GENERATED_PATH(), generatedFileText(r.hex, files.length));
    e.log(`behaviour_revision: ${r.hex}`);
    return 0;
  }
  e.write(GENERATED_PATH(), generatedFileText(r.revision, files.length));
  e.log(`behaviour_revision: ${r.revision}${r.state === 'clean' ? '' : ` (${r.state}: a local run, never a CI or prod value)`}`);
  return 0;
}

export function runGenerator(argv: string[], deps: CliDeps = {}): number {
  const err = deps.err ?? console.error;
  const fail: Fail = (problem, next) => {
    err(`Goal: compute behaviour_revision\nProblem: ${problem}\nLocation: lib/debate/calibrationLogger/genBehaviourRevision.ts\nNext Steps:\n${next.map(s => `  - ${s}`).join('\n')}`);
    return 1;
  };
  const emit: Emit = { log: deps.log ?? console.log, write: deps.write ?? ((f, t) => writeFileSync(f, t, 'utf-8')), fail };
  const { mode, expected, bad } = parseGeneratorArgs(argv);
  if (bad !== undefined) return fail(`unknown argument ${JSON.stringify(bad)}`, ['Use no flag, --stamp, --print, or --expect <12 hex>']);
  try {
    const files = deps.files ?? getBehaviourFiles();
    if (mode === 'expect') return runExpect(files, expected, deps.read, emit);
    const r = computeRevisionResult({ files, repoRoot: deps.repoRoot ?? repoRootOfThisFile(), git: deps.git, read: deps.read });
    return runPrintOrWrite(mode, files, r, emit);
  } catch (e) {
    return fail(`computing the revision failed: ${(e as Error).message}`, ['Fix the unreadable or invalid hashed file named above; no file was written']);
  }
}

// Guard: only run the generator when invoked as a script, not when imported by tests.
// Without this, `import { computeBehaviourRevision } from './genBehaviourRevision.js'`
// in the staleness test would regenerate the constant, making the test always pass.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = runGenerator(process.argv.slice(2));
}
