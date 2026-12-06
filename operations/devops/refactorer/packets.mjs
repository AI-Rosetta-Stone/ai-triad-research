#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1068 (t/1064 step 1): one JSON work packet per over-limit function, written to .refactor-queue/<id>.json.
//
//   node operations/devops/refactorer/packets.mjs [--issue N]... [--ticket t/103x] [--limit 10] [--repo DIR] [--out DIR] [--map FILE]
//
// Reads the complexity:refactor issues named in issue-ticket-map.json (the TL's 11 issues, p/9#1140; --issue narrows the set),
// takes each issue's FILE from its title ("Complexity: refactor <file>"), measures that file with measure.mjs (the same
// measure verify.mjs uses), and writes a packet for every function whose complexity is OVER the limit (default 10 = the packet target, TL p/9#1143; the
// 11-15 band is included; a function exactly at the limit is not emitted). A packet's own goal is targetCc 10.
//
// A packet is { id, file, function, startLine, endLine, cc, targetCc, testCommand, characterizationTest, ticket, issue, fileBaseline }:
//   id                   the first 12 hex digits of sha1(file NUL function NUL startLine): a rerun on an unchanged file overwrites, never
//                        duplicates, and two same-named functions in one file (two classes' run() methods) get different ids (t/1074 S3).
//                        NOTE: the id therefore CHANGES when a function moves to another line; a packet from before an edit above it
//                        is a different packet from the one made after. If two packets in one run still share an id, the run fails.
//   fileBaseline         [{ function, startLine, cc }] for EVERY function in the file over targetCc when the packet was made; verify.mjs
//                        fails a refactor that leaves another function over the target that was not over it before (complexity moved
//                        into a new helper), t/1074 S1.
//   testCommand          the narrowest command covering the file, run from the repo root. TS: Vitest on the test files that
//                        sit beside the file or import it. PowerShell: Pester on the test files that name the function.
//   characterizationTest null when a test covers the file; otherwise { path, note }: where the model writes a test first.
//   ticket               from the map; --ticket overrides it.
//
// Fails loudly: an issue whose file is missing, unreadable, unparsable or unnamed is reported with an actionable message and
// the run exits 1 after the other issues are done; nothing is skipped silently. Never pushes, comments or opens anything.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { actionableError, isPsFile, isTsFile, measureFile } from './measure.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const TARGET_CC = 10;
export const DEFAULT_LIMIT = 10;

/** PURE. Packet id: sha1(file NUL function NUL startLine), 12 hex digits. Changes when the function moves (t/1074 S3). */
export const packetId = (file, fn, startLine) => crypto.createHash('sha1').update(`${file}\0${fn}\0${startLine}`).digest('hex').slice(0, 12);

/** PURE. The file named in a complexity:refactor issue title, or null. */
export function fileFromTitle(title) {
  const m = /^Complexity:\s*refactor\s+(\S+)\s*$/i.exec(String(title ?? '').trim());
  return m ? m[1] : null;
}

/** Test files under dir (recursive), skipping node_modules and dot folders. */
function walk(dir, pick, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, pick, out);
    else if (pick(e.name)) out.push(p);
  }
  return out;
}

const posix = (p) => p.split(path.sep).join('/');

/** PURE. True when a test file's RELATIVE import specifiers resolve to `target` (an absolute path, extension ignored). */
export function importsFile(testPath, testText, target) {
  const noExt = (p) => p.replace(/\.[^./\\]+$/, '').split(path.sep).join('/');
  const want = noExt(target);
  const re = /(?:from|import|vi\.mock|require)\s*\(?\s*['"](\.{1,2}\/[^'"]*)['"]/g;
  for (let m = re.exec(testText); m; m = re.exec(testText)) {
    const got = noExt(path.resolve(path.dirname(testPath), m[1]));
    if (got === want || got === `${want}/index`) return true;
  }
  return false;
}

/**
 * The test files covering a TS file: a `<base>.test.ts(x)` beside it or in a sibling `__tests__`, plus any test file under
 * taxonomy-editor/src whose relative import resolves to it. Paths are relative to taxonomy-editor/ (a Vitest filter).
 */
export function coveringTsTests(repoRoot, file) {
  const te = path.join(repoRoot, 'taxonomy-editor');
  const abs = path.resolve(repoRoot, file);
  const base = path.basename(file).replace(/\.[^.]+$/, '');
  const dir = path.dirname(abs);
  const found = new Set();
  for (const t of walk(path.join(te, 'src'), (n) => /\.test\.tsx?$/.test(n))) {
    const name = path.basename(t).replace(/\.test\.tsx?$/, '');
    const near = name === base && (path.dirname(t) === dir || path.dirname(t) === path.join(dir, '__tests__'));
    let hit = near;
    if (!hit) { try { hit = importsFile(t, fs.readFileSync(t, 'utf8'), abs); } catch { /* unreadable test: not counted */ } }
    if (hit) found.add(posix(path.relative(te, t)));
  }
  return [...found].sort();
}

/** PURE (t/1078 items 3, 7). True when `text` names the PowerShell function `fn` as a whole word: Get-Foo does not match Get-FooBar or My-Get-Foo. */
export function namesPsFunction(text, fn) {
  const esc = fn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w-])${esc}(?![\\w-])`, 'i').test(text);
}

/** The Pester test files that name the function. Paths relative to the repo root. */
export function coveringPsTests(repoRoot, fn) {
  const found = [];
  for (const t of walk(path.join(repoRoot, 'tests'), (n) => /\.Tests\.ps1$/i.test(n))) {
    try { if (namesPsFunction(fs.readFileSync(t, 'utf8'), fn)) found.push(posix(path.relative(repoRoot, t))); } catch { /* unreadable */ }
  }
  return found.sort();
}

/** t/1292: cmd.exe refuses a command line over 8191 characters; a widely imported file (fileIO.ts: 150 test files, 7,429 chars) made verify.mjs report a passing suite as failing. Stay well under it. */
export const MAX_TEST_COMMAND_CHARS = 6000;

/**
 * PURE (t/1292). Keep the test files that fit `maxChars` once joined after `prefix`. Under the cap the list is returned unchanged and in its order.
 * Over it, the files that name the function come first, then the rest, each group in the input order, and files are added while they fit.
 * Returns { kept, dropped } (counts and the kept list), so the caller can say what it left out.
 */
export function capTestFiles(tests, { prefix, maxChars = MAX_TEST_COMMAND_CHARS, named = new Set() }) {
  const fits = (list) => prefix.length + list.reduce((n, t) => n + t.length + 1, 0) <= maxChars;
  if (fits(tests)) return { kept: tests, dropped: 0 };
  const ranked = [...tests.filter((t) => named.has(t)), ...tests.filter((t) => !named.has(t))];
  const kept = [];
  for (const t of ranked) { if (!fits([...kept, t])) continue; kept.push(t); }
  return { kept, dropped: tests.length - kept.length };
}

/** { testCommand, characterizationTest } for one function. */
export function testPlan(repoRoot, file, fn) {
  if (isPsFile(file)) {
    const tests = coveringPsTests(repoRoot, fn);
    if (tests.length) return { testCommand: `pwsh -NoProfile -Command "Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path ${tests.join(',')} -Output Minimal -CI"`, characterizationTest: null };
    const base = path.basename(file).replace(/\.[^.]+$/, '');
    return {
      testCommand: `pwsh -NoProfile -Command "Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/${base}.Characterization.Tests.ps1 -Output Minimal -CI"`,
      characterizationTest: { path: `tests/${base}.Characterization.Tests.ps1`, note: `No Pester test names ${fn}. Write this test FIRST, against the current behaviour, and confirm it passes before changing the function.` },
    };
  }
  const tests = coveringTsTests(repoRoot, file);
  if (tests.length) {
    const prefix = 'cd taxonomy-editor && pnpm exec vitest run ';
    const named = new Set(tests.filter((t) => { try { return namesPsFunction(fs.readFileSync(path.join(repoRoot, 'taxonomy-editor', t), 'utf8'), fn); } catch { return false; } }));
    const { kept, dropped } = capTestFiles(tests, { prefix, named });
    if (dropped) process.stderr.write(`WARN packets: ${file}: ${tests.length} covering test files do not fit one command line (cmd.exe limit); kept ${kept.length} (those naming ${fn} first), dropped ${dropped}
`);
    return { testCommand: `${prefix}${kept.join(' ')}`, characterizationTest: null };
  }
  const dir = path.posix.dirname(posix(file));
  const base = path.basename(file).replace(/\.[^.]+$/, '');
  const ext = /\.tsx$/.test(file) ? 'tsx' : 'ts';
  const testPath = `${dir}/${base}.characterization.test.${ext}`;
  return {
    testCommand: `cd taxonomy-editor && pnpm exec vitest run ${posix(path.relative('taxonomy-editor', testPath))}`,
    characterizationTest: { path: testPath, note: `No test imports or sits beside ${file}. Write this test FIRST, against the current behaviour of ${fn}, and confirm it passes before changing the function.` },
  };
}

/** Packets for one measured file. `measured` is measureFile()'s result. */
export function packetsFor({ repoRoot, file, measured, ticket, issue, limit = DEFAULT_LIMIT }) {
  const fileBaseline = measured.filter((f) => f.cc > TARGET_CC).sort((a, b) => a.startLine - b.startLine).map((f) => ({ function: f.function, startLine: f.startLine, cc: f.cc }));
  const packets = measured
    .filter((f) => f.cc > limit)
    .sort((a, b) => b.cc - a.cc || a.startLine - b.startLine)
    .map((f) => {
      const plan = testPlan(repoRoot, file, f.function);
      return {
        id: packetId(file, f.function, f.startLine), file, function: f.function, ...(f.qname ? { qname: f.qname } : {}), startLine: f.startLine, endLine: f.endLine, cc: f.cc,
        targetCc: TARGET_CC, testCommand: plan.testCommand, characterizationTest: plan.characterizationTest, ticket, issue, fileBaseline,
      };
    });
  assertUniqueIds(packets);
  return packets;
}

/** Throws an actionable error when two packets share an id (they would overwrite each other's file). */
export function assertUniqueIds(packets) {
  const seen = new Map();
  for (const p of packets) {
    const other = seen.get(p.id);
    if (other) {
      throw actionableError({
        goal: 'Write one packet per over-limit function',
        problem: `packets for ${other.file}:${other.startLine} (${other.function}) and ${p.file}:${p.startLine} (${p.function}) have the same id ${p.id}, so the second would overwrite the first`,
        location: 'operations/devops/refactorer/packets.mjs assertUniqueIds',
        nextSteps: ['This should not happen (the id hashes file, function and start line); report it with the two functions named above'],
      });
    }
    seen.set(p.id, p);
  }
}

/** The issue as { title, state }, from gh, or from REFACTOR_ISSUES_JSON ({ "<n>": { title, state } }) for tests and offline runs. */
export function fetchIssue(n, { env = process.env } = {}) {
  if (env.REFACTOR_ISSUES_JSON) {
    const all = JSON.parse(fs.readFileSync(env.REFACTOR_ISSUES_JSON, 'utf8'));
    if (!all[n]) throw actionableError({ goal: `Read issue #${n}`, problem: `it is not in ${env.REFACTOR_ISSUES_JSON}`, location: 'REFACTOR_ISSUES_JSON', nextSteps: ['Add the issue to the fixture file'] });
    return all[n];
  }
  const r = spawnSync('gh', ['issue', 'view', String(n), '--json', 'title,state'], { encoding: 'utf8' });
  if (r.status !== 0) {
    throw actionableError({ goal: `Read issue #${n}`, problem: `gh issue view failed: ${(r.stderr || r.error?.message || '').trim().slice(0, 200)}`, location: `issue #${n}`, nextSteps: ['Run `gh auth status`', 'Check the issue number in issue-ticket-map.json'] });
  }
  return JSON.parse(r.stdout);
}

/** Writes packets into outDir, one <id>.json each (an existing file is overwritten). Returns the paths. */
export function writePackets(outDir, packets) {
  fs.mkdirSync(outDir, { recursive: true });
  return packets.map((p) => {
    const f = path.join(outDir, `${p.id}.json`);
    fs.writeFileSync(f, `${JSON.stringify(p, null, 2)}\n`);
    return f;
  });
}

/**
 * A CHECK, never a write (t/1074 S2): throws an actionable error when git does not ignore the queue folder, so a packet run cannot
 * leave untracked packet files that someone then commits. The ignore entry is committed in the repo's .gitignore, not added at runtime.
 */
export function assertQueueIgnored(repoRoot, queueDirName = '.refactor-queue') {
  const r = spawnSync('git', ['-C', repoRoot, 'check-ignore', '-q', `${queueDirName}/x.json`], { encoding: 'utf8' });
  if (r.status === 0) return;
  throw actionableError({
    goal: `Write packets under ${queueDirName}/`,
    problem: `git does not ignore ${queueDirName}/ in ${repoRoot} (check-ignore exit ${r.status}), and packets.mjs never edits a tracked file such as .gitignore`,
    location: path.join(repoRoot, '.gitignore'),
    nextSteps: [`Commit the line ${queueDirName}/ to .gitignore (it ships with the refactorer tooling), or run from a checkout that has it`],
  });
}

export function parseArgs(argv) {
  const a = { issues: [], ticket: null, limit: DEFAULT_LIMIT, repo: null, out: null, map: path.join(here, 'issue-ticket-map.json') };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw actionableError({ goal: 'Read the arguments', problem: `${k} needs a value`, location: 'packets.mjs', nextSteps: ['Pass a value after the flag'] }); return argv[++i]; };
    if (k === '--issue') a.issues.push(String(v()).replace(/^#/, ''));
    else if (k === '--ticket') a.ticket = v();
    else if (k === '--limit') a.limit = Number(v());
    else if (k === '--repo') a.repo = v();
    else if (k === '--out') a.out = v();
    else if (k === '--map') a.map = v();
    else throw actionableError({ goal: 'Read the arguments', problem: `unknown argument ${k}`, location: 'packets.mjs', nextSteps: ['See the usage at the top of packets.mjs'] });
  }
  if (!Number.isFinite(a.limit) || a.limit < 1) throw actionableError({ goal: 'Read the arguments', problem: `--limit ${a.limit} is not a positive number`, location: 'packets.mjs', nextSteps: ['Pass a whole number such as 10'] });
  return a;
}

export async function main(argv, { log = console.log, err = console.error, env = process.env } = {}) {
  const args = parseArgs(argv);
  const repoRoot = path.resolve(args.repo ?? spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim());
  const outDir = path.resolve(args.out ?? path.join(repoRoot, '.refactor-queue'));
  let map;
  try { map = JSON.parse(fs.readFileSync(args.map, 'utf8')); } catch (e) {
    throw actionableError({ goal: 'Read the issue to ticket map', problem: e.message, location: args.map, nextSteps: ['Check that issue-ticket-map.json exists and is valid JSON'] });
  }
  const issues = args.issues.length ? args.issues : Object.keys(map);
  // t/1074 S2: a check, not a write: packets must land in a git-ignored folder, or the run stops before writing anything.
  const rel = path.relative(repoRoot, outDir);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) assertQueueIgnored(repoRoot, rel.split(path.sep).join('/'));
  const all = [];
  let failed = 0, written = 0;
  for (const n of issues) {
    try {
      const ticket = args.ticket ?? map[n];
      if (!ticket) throw actionableError({ goal: `Emit packets for issue #${n}`, problem: 'the issue is not in the issue-ticket map and no --ticket was given', location: args.map, nextSteps: [`Add "${n}" to the map, or pass --ticket t/103x`] });
      const issue = fetchIssue(n, { env });
      const file = fileFromTitle(issue.title);
      if (!file) throw actionableError({ goal: `Emit packets for issue #${n}`, problem: `the title does not name a file ("${issue.title}")`, location: `issue #${n}`, nextSteps: ['The title must read "Complexity: refactor <file>"'] });
      if (String(issue.state).toUpperCase() !== 'OPEN') err(`WARN issue #${n} is ${issue.state}; emitting its packets anyway`);
      if (!isTsFile(file) && !isPsFile(file)) throw actionableError({ goal: `Emit packets for issue #${n}`, problem: `${file} is not a TypeScript, JavaScript or PowerShell file`, location: `issue #${n}`, nextSteps: ['Only those file types can be measured'] });
      const measured = await measureFile(repoRoot, file, { toolsRoot: env.REFACTOR_TOOLS_ROOT ? path.resolve(env.REFACTOR_TOOLS_ROOT) : repoRoot });
      const packets = packetsFor({ repoRoot, file, measured, ticket, issue: Number(n), limit: args.limit });
      assertUniqueIds([...all, ...packets]);   // across files in this run too: nothing is written for a colliding set
      all.push(...packets);
      writePackets(outDir, packets);
      written += packets.length;
      log(`#${n} ${file}: ${measured.length} function(s) measured, ${packets.length} over ${args.limit} -> ${packets.map((p) => `${p.id} ${p.function} cc=${p.cc}`).join('; ') || 'none'}`);
    } catch (e) {
      failed++;
      err(`ERROR issue #${n}: ${e.message}`);
    }
  }
  log(`${written} packet(s) written to ${outDir}; ${failed} issue(s) failed`);
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`ERROR: ${e.message}`); process.exit(2); });
}
