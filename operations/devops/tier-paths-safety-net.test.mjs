// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1912 (child of t/1910; TL ruling p/9#1597): the SAFETY NET behind the R1 floor on taxonomy-editor/src/server/ai/*.
// Every non-test file under server/ai/ must be either floored by an r1Paths / r1Globs entry of .github/ci/tier-paths.json (so changing it needs Tier: T2) or listed in the
// `r1Exempt` map of the same file ({ path: reason }, a non-empty reason; empty today). So if the glob is ever NARROWED, a file the narrower glob no longer covers fails THIS test
// until someone classifies it on purpose (floor it again, or exempt it with a reason a reviewer reads). Test files (*.test.ts, *.test.tsx, __tests__/) are not floored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkR1 } from './tier-check-predicate.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AI_DIR = 'taxonomy-editor/src/server/ai';
const CONFIG_PATH = path.join(REPO, '.github', 'ci', 'tier-paths.json');

/** PURE. Is this path a test file (not floored, not in the net)? */
export function isTestPath(p) {
  return /(^|\/)__tests__\//.test(p) || /\.test\.[cm]?[jt]sx?$/.test(p) || /\.spec\.[cm]?[jt]sx?$/.test(p);
}

/**
 * PURE. The files that are NOT classified: not floored by config.r1Paths / config.r1Globs (the SAME matcher the tier check uses, checkR1) and not listed in config.r1Exempt with a
 * non-empty string reason. Returns { unclassified: string[], badExempt: string[] } where badExempt names exempt entries that are unusable: an empty or non-string reason, a path that is
 * not a file under the directory (stale), or a path the config already floors (redundant, and a sign someone is hedging).
 */
export function classify(files, config, dir = AI_DIR) {
  const exempt = config.r1Exempt ?? {};
  const unclassified = [];
  for (const f of files.filter((x) => !isTestPath(x)).sort()) {
    if (checkR1([f], config)) continue;
    const why = exempt[f];
    if (typeof why === 'string' && why.trim() !== '') continue;
    unclassified.push(f);
  }
  const set = new Set(files.filter((x) => !isTestPath(x)));
  const badExempt = [];
  for (const [p, why] of Object.entries(exempt)) {
    if (typeof why !== 'string' || why.trim() === '') badExempt.push(`${p}: the reason must be a non-empty string`);
    else if (!p.startsWith(dir + '/') || !set.has(p)) badExempt.push(`${p}: not a non-test file under ${dir}/ (stale entry)`);
    else if (checkR1([p], { ...config, r1Exempt: undefined })) badExempt.push(`${p}: already floored by r1Paths/r1Globs, so it is not an exemption`);
  }
  return { unclassified, badExempt };
}

/** PURE. A listing that looks like the real server/ai tree (a moved or renamed folder must not make the net pass over zero files). */
export function treeLooksReal(files) { return files.filter((f) => !isTestPath(f)).length >= 10; }

/** Impure. The tracked files under dir (git ls-files; an fs walk when git is unavailable). */
export function listFiles(dir = AI_DIR, repo = REPO) {
  try {
    return execFileSync('git', ['-C', repo, 'ls-files', '--', dir], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').map((s) => s.trim()).filter(Boolean);
  } catch {
    const out = []; const walk = (rel) => { for (const e of fs.readdirSync(path.join(repo, rel), { withFileTypes: true })) { const p = `${rel}/${e.name}`; if (e.isDirectory()) walk(p); else out.push(p); } };
    walk(dir); return out;
  }
}

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

test('t/1912 the real tree: every non-test file under taxonomy-editor/src/server/ai/ is floored by r1Paths/r1Globs or listed in r1Exempt with a reason', () => {
  const files = listFiles();
  assert.ok(treeLooksReal(files), `expected the server/ai tree to have 10+ non-test files, found ${files.length}: did the folder move? Update AI_DIR and the r1Globs together`);
  const { unclassified, badExempt } = classify(files, config);
  assert.deepEqual(unclassified, [], `these server/ai files are neither floored by .github/ci/tier-paths.json r1Globs/r1Paths nor listed in r1Exempt with a reason; floor them again or exempt them on purpose: ${unclassified.join(', ')}`);
  assert.deepEqual(badExempt, [], `unusable r1Exempt entries: ${badExempt.join('; ')}`);
});

test('t/1912 the config carries the r1Exempt map: an object of string reasons (empty today), and the check tolerates it', () => {
  assert.equal(typeof config.r1Exempt, 'object'); assert.ok(config.r1Exempt && !Array.isArray(config.r1Exempt), 'r1Exempt is an object map');
  for (const [p, why] of Object.entries(config.r1Exempt)) assert.ok(typeof why === 'string' && why.trim() !== '', `${p} has no reason`);
  // the tier check reads r1Paths/r1Globs/schemaDirPrefixes only: an extra key never changes a verdict
  assert.equal(checkR1(['taxonomy-editor/src/server/ai/aiBackends.ts'], config), 'taxonomy-editor/src/server/ai/aiBackends.ts');
  assert.equal(checkR1(['README.md'], config), null);
});

test('t/1912 FAILING ARM: a config that NARROWS the glob leaves an unclassed file, and the net catches it', () => {
  const files = [`${AI_DIR}/aiBackends.ts`, `${AI_DIR}/keyRotator.ts`, `${AI_DIR}/data/geoCountryIpv4.json`, `${AI_DIR}/aiBackends.test.ts`, `${AI_DIR}/__tests__/x.ts`];
  const narrowed = { r1Paths: [], r1Globs: [`${AI_DIR}/aiBackends*`], schemaDirPrefixes: [], r1Exempt: {} };
  const r = classify(files, narrowed);
  assert.deepEqual(r.unclassified, [`${AI_DIR}/data/geoCountryIpv4.json`, `${AI_DIR}/keyRotator.ts`], 'the files the narrowed glob no longer covers, sorted; tests are never in the net');
  // the glob as it is today covers all of them, including the nested data/ folder (the matcher's * crosses /)
  assert.deepEqual(classify(files, config).unclassified, []);
});

test('t/1912 an exemption classifies a file ONLY with a non-empty string reason; a stale, redundant or reasonless entry is itself a failure', () => {
  const files = [`${AI_DIR}/a.ts`, `${AI_DIR}/b.ts`];
  const base = { r1Paths: [], r1Globs: [`${AI_DIR}/a.ts`], schemaDirPrefixes: [] };
  assert.deepEqual(classify(files, { ...base, r1Exempt: {} }).unclassified, [`${AI_DIR}/b.ts`]);
  assert.deepEqual(classify(files, { ...base, r1Exempt: { [`${AI_DIR}/b.ts`]: 'pure constants, no secret or auth path (reviewed)' } }), { unclassified: [], badExempt: [] });
  assert.deepEqual(classify(files, { ...base, r1Exempt: { [`${AI_DIR}/b.ts`]: '' } }).unclassified, [`${AI_DIR}/b.ts`], 'an empty reason exempts nothing');
  assert.deepEqual(classify(files, { ...base, r1Exempt: { [`${AI_DIR}/b.ts`]: '   ' } }).unclassified, [`${AI_DIR}/b.ts`], 'a blank reason exempts nothing');
  assert.deepEqual(classify(files, { ...base, r1Exempt: { [`${AI_DIR}/b.ts`]: 7 } }).unclassified, [`${AI_DIR}/b.ts`], 'a non-string reason exempts nothing');
  const bad = classify(files, { ...base, r1Exempt: { [`${AI_DIR}/b.ts`]: 'ok', [`${AI_DIR}/gone.ts`]: 'was here', [`${AI_DIR}/a.ts`]: 'hedging', 'other/dir/x.ts': 'elsewhere', [`${AI_DIR}/c.ts`]: '' } }).badExempt;
  assert.equal(bad.length, 4);
  assert.ok(bad.some((m) => /gone\.ts: not a non-test file under .* \(stale entry\)/.test(m)));
  assert.ok(bad.some((m) => /a\.ts: already floored/.test(m)));
  assert.ok(bad.some((m) => /other\/dir\/x\.ts: not a non-test file/.test(m)));
  assert.ok(bad.some((m) => /c\.ts: the reason must be a non-empty string/.test(m)));
});

test('t/1912 isTestPath: test files and __tests__ folders are out of the net, source files are in', () => {
  for (const p of ['a.test.ts', 'x/y.test.tsx', 'x/__tests__/h.ts', 'a.test.mjs', 'a.spec.ts']) assert.equal(isTestPath(p), true, p);
  for (const p of ['a.ts', 'x/contest.ts', 'x/latest.ts', 'x/data/geo.json', 'x/test-helpers.ts', 'x/a.test.ts.map', 'x/a.test.ts.snap']) assert.equal(isTestPath(p), false, p);
});

test('t/1912 treeLooksReal: an empty or tiny listing (a moved folder) does not count, test files do not pad it', () => {
  assert.equal(treeLooksReal([]), false);
  assert.equal(treeLooksReal(Array.from({ length: 9 }, (_, i) => `${AI_DIR}/f${i}.ts`)), false);
  assert.equal(treeLooksReal(Array.from({ length: 10 }, (_, i) => `${AI_DIR}/f${i}.ts`)), true);
  assert.equal(treeLooksReal(Array.from({ length: 30 }, (_, i) => `${AI_DIR}/f${i}.test.ts`)), false, 'only non-test files count');
});

test('t/1912 an exemption for a TEST file is a stale entry (tests are not in the net)', () => {
  const files = [`${AI_DIR}/a.ts`, `${AI_DIR}/a.test.ts`];
  const r = classify(files, { r1Paths: [], r1Globs: [`${AI_DIR}/a.ts`], schemaDirPrefixes: [], r1Exempt: { [`${AI_DIR}/a.test.ts`]: 'a test file' } });
  assert.equal(r.badExempt.length, 1); assert.match(r.badExempt[0], /a\.test\.ts: not a non-test file/);
});
