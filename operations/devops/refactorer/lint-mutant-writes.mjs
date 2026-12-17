// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2363 (t/2355 C; Lead p/233#1608): a lint for the root cause of t/2231 and t/2355. Twice a hand-written MUTANT script wrote a mutated copy of a file and restored it by a variable that
// no longer held the path it had mutated (`$p` shadowing), overwriting the user-scope Pester.ps1. safe-mutant-write.mjs (t/2361) is the one safe way to write and restore a mutant, and the
// runners use it (t/2362). This lint flags a script that LOOKS like a mutant script, WRITES a file, and does not use that module.
//
//   node lint-mutant-writes.mjs [--base <ref>] [--untracked] [--all] [--root <dir>] [files...]
//
// WHAT IT SCANS: with `files`, those; with `--base <ref>`, the files added or modified between <ref>...HEAD (what a pre-push or CI step sees); with `--all`, every tracked file; `--untracked` adds the
// untracked, non-ignored files (hand-made scratch scripts are never committed, which is how they escaped before). Only JS/TS (.mjs .js .cjs .ts) and PowerShell (.ps1 .psm1) files.
// WHAT IT FLAGS: a file whose PATH or CODE mentions mutant/mutation/mutate, that has a write call in its CODE (comments are ignored), and does not mention safe-mutant-write / safeMutantWrite /
// withMutant / restoreOriginal. It is a HEURISTIC and says so: it cannot see a script that neither names itself nor its job with those words.
// EXEMPT: test files (*.test.*, *.Tests.ps1: their fixtures are scratch repos, and the runner tests prove the behaviour), the helper itself, and a file with a line `lint:mutant-write-ok <reason>` in a comment
// (a reviewed, visible exemption; the reason is required). Exit 0 clean, 1 something flagged, 3 could not run.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SCRIPT_EXT = /\.(?:mjs|cjs|js|ts|ps1|psm1)$/i;
export const IS_PS = /\.(?:ps1|psm1)$/i;
const TEST_FILE = /(?:\.test\.[cm]?[jt]s|\.Tests\.ps1|\.spec\.[cm]?[jt]s)$/i;
const HELPER_FILE = /(?:^|\/)operations\/devops\/refactorer\/safe-mutant-write\.mjs$/;
/** Reviewed exemptions by exact repo path (each with its reason; the file's owner is not edited to carry a marker). */
export const EXEMPT_PATHS = Object.freeze({
  'operations/devops/refactorer/drive.ps1': 'the refactor driver: it writes its own queue, log and session files and runs verify.mjs --mutation (which writes through safe-mutant-write); it writes no mutant',
});
export const WRITE_JS = /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|copyFileSync|copyFile|renameSync|rename|rmSync|unlinkSync|truncateSync|createWriteStream)\s*\(|\bfs\.promises\.(?:writeFile|appendFile|rm|unlink)\b/;
export const WRITE_PS = /\b(?:Set-Content|Add-Content|Out-File|Remove-Item|Copy-Item|Move-Item|New-Item|Rename-Item|Tee-Object|Export-Clixml|Export-Csv)\b|\[(?:System\.)?IO\.File\]::(?:Write|Append|Delete|Copy|Move|Create|Replace)/i;
// `mutant` only (the incident scripts were t2120-mutants.mjs, ps-mutants, "mutant runner"): `mutation` and `mutate` also name ordinary data-mutation code (storage stores, lead-image backfill) and flagged 24 of those.
export const MUTANT_WORD = /mutants?\b|\bmutant/i;
export const HELPER_USE = /safe-mutant-write|safeMutantWrite|withMutant|restoreOriginal/;
const OK_MARK = /^[ \t]*(?:\/\/+|#+)[ \t]*lint:mutant-write-ok[ \t]+(\S.*)$/m;   // t/2374: on a COMMENT line (// or #), not inside a string or code

/** PURE. The code lines of `text` (whole-line comments removed; trailing comments are kept, which can only add a match). */
export function codeOf(text, ps) {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  let inBlock = false;
  for (const l of lines) {
    if (ps) {
      if (inBlock) { if (/#>/.test(l)) inBlock = false; continue; }
      if (/^\s*<#/.test(l)) { if (!/#>/.test(l)) inBlock = true; continue; }
      if (/^\s*#/.test(l)) continue;
    } else {
      if (inBlock) { if (/\*\//.test(l)) inBlock = false; continue; }
      if (/^\s*\/\*/.test(l)) { if (!/\*\//.test(l)) inBlock = true; continue; }
      if (/^\s*\/\//.test(l)) continue;
    }
    out.push(l);
  }
  return out.join('\n');
}

/** PURE. { flagged, exempt, reason } for one file. */
export function lintFile(file, text) {
  const norm = String(file).replace(/\\/g, '/');
  if (!SCRIPT_EXT.test(norm)) return { flagged: false, reason: 'not a script' };
  if (TEST_FILE.test(norm)) return { flagged: false, exempt: 'test file' };
  if (HELPER_FILE.test(norm)) return { flagged: false, exempt: 'the helper itself' };
  const listed = Object.entries(EXEMPT_PATHS).find(([p]) => norm === p || norm.endsWith(`/${p}`));
  if (listed) return { flagged: false, exempt: `lint:exempt-path: ${listed[1]}` };
  const ps = IS_PS.test(norm);
  const code = codeOf(text, ps);
  if (!(MUTANT_WORD.test(norm) || MUTANT_WORD.test(code))) return { flagged: false, reason: 'does not look like a mutant script' };
  if (!(ps ? WRITE_PS : WRITE_JS).test(code)) return { flagged: false, reason: 'writes no file' };
  if (HELPER_USE.test(code)) return { flagged: false, reason: 'uses safe-mutant-write' };
  const ok = OK_MARK.exec(String(text));
  if (ok) return { flagged: false, exempt: `lint:mutant-write-ok: ${ok[1].trim().slice(0, 120)}` };
  return { flagged: true, reason: `${norm} mentions mutant and writes a file but does not use safe-mutant-write.mjs (t/2231, t/2355)` };
}

const git = (root, args) => {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(`git ${args.slice(0, 2).join(' ')} failed: ${r.error?.message ?? String(r.stderr).trim().slice(0, 200)}`);
  return r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
};

/** The files to scan, repo-relative. */
export function filesToScan({ root, base = null, all = false, untracked = false, files = [] }, run = git) {
  const set = new Set(files);
  if (base) for (const f of run(root, ['diff', '--name-only', '--diff-filter=AM', `${base}...HEAD`])) set.add(f);
  if (all) for (const f of run(root, ['ls-files'])) set.add(f);
  if (untracked) for (const f of run(root, ['ls-files', '--others', '--exclude-standard'])) set.add(f);
  return [...set].filter((f) => SCRIPT_EXT.test(f));
}

export function lintFiles({ root, files, read = (f) => fs.readFileSync(path.join(root, f), 'utf8') }) {
  const flagged = []; const exempt = []; const unreadable = []; let scanned = 0;
  for (const f of files) {
    let text;
    // A DELETED file (ENOENT) is not a script to lint; any other read failure is counted and printed (t/2374), never a flag and never silent.
    try { text = read(f); } catch (e) { if (!/ENOENT/.test(String(e?.code ?? e?.message ?? ''))) unreadable.push({ file: f, reason: String(e?.message ?? e).split('\n')[0].slice(0, 120) }); continue; }
    scanned += 1;
    const r = lintFile(f, text);
    if (r.flagged) flagged.push({ file: f, reason: r.reason }); else if (r.exempt && r.exempt.startsWith('lint:')) exempt.push({ file: f, reason: r.exempt });
  }
  return { scanned, flagged, exempt, unreadable };
}

export function main(argv, { log = console.log, err = console.error, run = git, read = null } = {}) {
  const o = { base: null, all: false, untracked: false, root: process.cwd(), files: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--base') o.base = argv[++i]; else if (k === '--all') o.all = true; else if (k === '--untracked') o.untracked = true; else if (k === '--root') o.root = path.resolve(argv[++i]);
    else if (k.startsWith('-')) { err(`lint-mutant-writes: unknown argument ${JSON.stringify(k)}`); return 3; } else o.files.push(k);
  }
  if (o.base !== null && (!/^[A-Za-z0-9._\/-]{1,200}$/.test(o.base) || o.base.startsWith('-'))) { err(`lint-mutant-writes: --base ${JSON.stringify(o.base)} is not a ref name`); return 3; }
  if (!o.base && !o.all && !o.untracked && !o.files.length) { err('lint-mutant-writes: name files, or pass --base <ref>, --untracked or --all'); return 3; }
  let files;
  try { files = filesToScan(o, run); } catch (e) { err(`lint-mutant-writes: ${e.message}`); return 3; }
  const r = lintFiles({ root: o.root, files, ...(read ? { read } : {}) });
  for (const e of r.exempt) log(`exempt ${e.file}: ${e.reason}`);
  for (const f of r.flagged) err(`FLAGGED ${f.reason}\n  Next: write and restore the mutant with withMutant() from operations/devops/refactorer/safe-mutant-write.mjs, or run the check through verify.mjs --mutation or pr-diff-mutation.mjs.`);
  for (const u of r.unreadable) err(`WARN: lint-mutant-writes could not read ${u.file} (${u.reason}); it was NOT linted`);
  log(`lint-mutant-writes: ${r.scanned} script(s) scanned, ${r.flagged.length} flagged, ${r.exempt.length} exempt, ${r.unreadable.length} unreadable (a heuristic: it only sees scripts that say "mutant")`);
  return r.flagged.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) process.exitCode = main(process.argv.slice(2));
