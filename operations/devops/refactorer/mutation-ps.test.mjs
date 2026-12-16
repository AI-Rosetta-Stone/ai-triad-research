// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1304: PowerShell mutation operators for verify.mjs --mutation.
// Run: node --test operations/devops/refactorer/mutation-ps.test.mjs   (needs pwsh on PATH)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { applyMutant, finishSites, runMutation, OPERATORS, DEFAULT_CAP_MIN, DEFAULT_PS_CAP_MIN } from './mutation.mjs';
import { checkSiteOffsets, psParseErrorCounts, psSites } from './mutation-ps.mjs';
import { runShell } from './verify.mjs';

const HAS_PWSH = spawnSync(process.env.AITRIAD_PWSH || 'pwsh', ['-NoProfile', '-Command', '1'], { encoding: 'utf8' }).status === 0;
const needPwsh = { skip: !HAS_PWSH && 'pwsh is not on PATH' };

const FN = [
  'function Get-Band {',                                                              // 1
  '    param([int]$N, [string]$Mode)',
  "    if ($N -lt 0) { throw 'negative values are not allowed' }",                    // 3
  "    $v = if ($N -gt 100) { throw 'too large to band' }",                           // 4  (C2 here leaves `$v = ;`: an INVALID mutant)
  "    $label = 'small'",                                                             // 5
  "    if ($N -ge 10 -and $Mode -eq 'wide') { $label = 'medium' }",                   // 6
  "    if ($N -ge 50) { $label = 'large' }",                                          // 7
  '    try { Write-Output $label | Out-Null } catch { throw $_ }',                    // 8
  '    return $label',                                                                // 9
  '}',                                                                                // 10
];
const CHECK = `. (Join-Path $PSScriptRoot 'src.ps1')
function Fail($m) { Write-Host "FAIL $m"; exit 1 }
if ((Get-Band -N 5 -Mode 'x') -ne 'small') { Fail 'small' }
if ((Get-Band -N 10 -Mode 'wide') -ne 'medium') { Fail 'medium' }
if ((Get-Band -N 10 -Mode 'narrow') -ne 'small') { Fail 'narrow' }
if ((Get-Band -N 50 -Mode 'x') -ne 'large') { Fail 'large' }
if ((Get-Band -N 9 -Mode 'wide') -ne 'small') { Fail 'edge9' }
try { Get-Band -N -1 -Mode 'x'; Fail 'no throw for negative' } catch { if ($_.Exception.Message -ne 'negative values are not allowed') { Fail 'neg message' } }
try { Get-Band -N 101 -Mode 'x'; Fail 'no throw for large' } catch { if ($_.Exception.Message -ne 'too large to band') { Fail 'large message' } }
exit 0
`;
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** A one-commit repo holding src.ps1 (the function after `prefix`, joined with `eol`) and check.ps1. Returns the packet. */
function fixture({ prefix = [], eol = '\n', bom = false } = {}) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't1304-'));
  const lines = [...prefix, ...FN, ''];
  fs.writeFileSync(path.join(r, 'src.ps1'), Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(lines.join(eol), 'utf8')]));
  fs.writeFileSync(path.join(r, 'check.ps1'), CHECK);
  const git = (...a) => execFileSync('git', ['-C', r, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', '-c', 'core.autocrlf=false', ...a], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  const startLine = prefix.length + 1;
  const packet = { id: 'ps1304ps1304', file: 'src.ps1', function: 'Get-Band', startLine, endLine: startLine + FN.length - 1, cc: 9, targetCc: 4, testCommand: 'pwsh -NoProfile -File check.ps1', characterizationTest: null, ticket: 't/1304', issue: 1, fileBaseline: [] };
  return { r, packet, abs: path.join(r, 'src.ps1'), done: () => fs.rmSync(r, { recursive: true, force: true }) };
}
const TEST_TREE = { assertWorktree: (d) => d };   // t/2362: the scratch repos are main working trees; the linked-worktree guard has its own tests, every other safe-write refusal stays real
const go = (f) => runMutation(f.packet, { repoRoot: f.r, run: runShell, timeoutMs: 120000, safeWrite: TEST_TREE });

test('sites: the nine operators come from the PowerShell parser, inside the function range only, spelled as the source spells them', needPwsh, () => {
  const src = [...FN, '', "function Other { if ($true) { return 'outside the range' } }", ''].join('\n');
  const sites = psSites(src, { startLine: 1, endLine: FN.length });
  const ops = new Set(sites.map((s) => s.op));
  for (const op of ['S1', 'C1', 'C2', 'T1', 'R1', 'O1']) assert.ok(ops.has(op), `${op} has a site: ${[...ops]}`);
  assert.ok(sites.every((s) => s.line >= 1 && s.line <= FN.length), 'nothing outside the packet function');
  const text = (s) => src.slice(s.start, s.end);
  assert.ok(sites.some((s) => s.op === 'C1' && text(s) === '-and' && s.replacement === '-or'), '-and swaps to -or');
  assert.ok(sites.some((s) => s.op === 'O1' && text(s) === '-lt' && s.replacement === '-le'));
  assert.ok(sites.some((s) => s.op === 'O1' && text(s) === '-eq' && s.replacement === '-ne'));
  const upper = psSites('function F { param($a) if ($a -AND $a -GT 2) { return $a } }\n', { startLine: 1, endLine: 1 });
  assert.ok(upper.some((s) => s.replacement === '-OR') && upper.some((s) => s.replacement === '-GE'), 'the token keeps its upper-case spelling');
  const small = "function F { param($a) Write-Verbose 'x'; $lvl = 'warn'; if ($a) { $lvl = 'error' } }\n";
  const more = psSites(small, { startLine: 1, endLine: 1 });
  assert.deepEqual(more.filter((s) => s.op === 'S2').map((s) => s.replacement), ["'error'", "'warn'"], 'S2 swaps a level literal');
  assert.ok(more.some((s) => s.op === 'E1' && small.slice(s.start, s.end) === "Write-Verbose 'x'" && s.replacement === ';'), 'E1 drops a bare command statement');
  const { skipped } = finishSites(sites, src, { startLine: 1, endLine: FN.length });
  assert.deepEqual(skipped, ['S2', 'B1', 'E1'], 'the operators with no site (no site in this source) are listed as skipped, as on the TS side');
  assert.ok(OPERATORS.includes('B1'));
});

test('&& and || (PowerShell pipeline-chain operators) are never mutation sites', needPwsh, () => {
  const src = 'function F { Get-Date && Get-Date || Get-Date }\n';
  assert.deepEqual(psSites(src, { startLine: 1, endLine: 1 }).filter((s) => s.op === 'C1' || s.op === 'O1'), []);
});

test('B1: a ternary gets both branch-collapse mutants', needPwsh, () => {
  const src = "function F { param($a) $v = $a ? 'yyyy' : 'nnnn'; $v }\n";
  const b1 = psSites(src, { startLine: 1, endLine: 1 }).filter((s) => s.op === 'B1');
  assert.deepEqual(b1.map((s) => s.replacement).sort(), ["('nnnn')", "('yyyy')"]);
});

for (const [name, opts] of [
  ['LF, ASCII only (control)', {}],
  ['CRLF line endings', { eol: '\r\n' }],
  ['a non-ASCII character (and a non-BMP emoji) before the function', { prefix: ['# Café — naïve résumé 😀 notes', '# 日本語 comment', ''] }],
  ['CRLF AND non-ASCII before the function', { eol: '\r\n', prefix: ['# Café — 😀', ''] }],
  ['a UTF-8 BOM and CRLF', { eol: '\r\n', bom: true }],
]) {
  test(`offsets: ${name}: every site covers exactly the text the parser reported, and every mutant applies at the right place`, needPwsh, () => {
    const f = fixture(opts);
    try {
      const source = fs.readFileSync(f.abs).toString('utf8');
      const sites = psSites(source, f.packet);   // throws on any disagreement
      assert.ok(sites.length >= 15, `sites found: ${sites.length}`);
      // A site applied at the right offset changes only its own span: the mutated text differs from the original in exactly that place.
      for (const s of sites) {
        const m = applyMutant(source, s);
        assert.equal(m.slice(0, s.start), source.slice(0, s.start));
        assert.equal(m.slice(s.start + s.replacement.length), source.slice(s.end));
      }
      // And the parser agrees: C1 operator swaps parse, so a wrong offset would have shown here as a parse error.
      const swaps = sites.filter((s) => s.op === 'C1' && /^-(or|and)$/i.test(s.replacement));
      assert.ok(swaps.length >= 1);
      assert.ok(psParseErrorCounts(swaps.map((s) => applyMutant(source, s))).every((n) => n === 0));
    } finally { f.done(); }
  });
}

test('offsets: a site shifted by one is a loud error (never a quiet survivor)', needPwsh, () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, 'ps-mutants.ps1'), 'utf8');
  const good = { op: 'O1', start: 0, end: 4, text: source.slice(0, 4), replacement: 'x', line: 1 };
  assert.doesNotThrow(() => checkSiteOffsets(source, [good]));
  assert.throws(() => checkSiteOffsets(source, [{ ...good, start: 1, end: 5 }]), /offsets disagree with the text/);
});

test('INVALID uses the real parser error count: broken text has errors, valid text has none', needPwsh, () => {
  const counts = psParseErrorCounts(['function f { if ($a -gt 1 { 1 } }', 'function f { $x = 1 + ; }', 'function f { return 1 -gt }', 'function f { if ($a) { 1 } }', '﻿function f { 1 }']);
  assert.ok(counts[0] > 0 && counts[1] > 0 && counts[2] > 0, `broken: ${counts}`);
  assert.equal(counts[3], 0);
  assert.equal(counts[4], 0, 'a leading BOM does not make a valid file invalid');
  assert.deepEqual(psParseErrorCounts([]), []);
});

test('runMutation on a .ps1 packet: a defending test PASSES, the broken mutant is INVALID (not killed), the file is restored byte-for-byte', needPwsh, async () => {
  const f = fixture();
  try {
    const before = sha(f.abs);
    const res = await go(f);
    assert.match(res.line, /^PASS mutation=\d+\/\d+ \(\d+%\) valid=\d+ invalid=[1-9]\d* bar=80% min=5 base=\d+s bands=\d\/4/, `${res.line}\n${res.detail.join('\n')}`);
    const invalid = res.detail.filter((l) => /INVALID/.test(l));
    assert.ok(invalid.length >= 1, 'the `$v = ;` mutant is reported INVALID');
    assert.ok(invalid.every((l) => !/KILLED/.test(l)), 'an invalid mutant is never counted as killed');
    const m = /mutation=(\d+)\/(\d+)/.exec(res.line);
    const total = res.detail.filter((l) => /^  #\d+ /.test(l)).length;
    assert.equal(Number(m[2]) + invalid.length, total, 'valid + invalid = every mutant run');
    assert.ok(res.detail.some((l) => /skipped operators/.test(l)));
    assert.equal(sha(f.abs), before);
  } finally { f.done(); }
});

test('runMutation on a .ps1 packet with CRLF and non-ASCII before the function still judges the function and restores the bytes', needPwsh, async () => {
  const f = fixture({ eol: '\r\n', prefix: ['# Café — 😀 naïve', ''] });
  try {
    const before = sha(f.abs);
    const res = await go(f);
    assert.match(res.line, /^PASS mutation=/, `${res.line}\n${res.detail.join('\n')}`);
    assert.equal(sha(f.abs), before);
  } finally { f.done(); }
});

test('runMutation on a .ps1 packet whose test only checks it runs: UNDEFENDED, survivors named', needPwsh, async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.r, 'check.ps1'), ". (Join-Path $PSScriptRoot 'src.ps1')\n$null = Get-Band -N 5 -Mode 'x'\nexit 0\n");
    execFileSync('git', ['-C', f.r, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', 'commit', '-q', '-am', 'weak']);
    const res = await go(f);
    assert.match(res.line, /^FAIL mutation=/, res.line);
    assert.ok(res.detail.some((l) => /^SURVIVED #\d+ /.test(l)));
  } finally { f.done(); }
});

test('a non-TS, non-PowerShell file is still refused', async () => {
  await assert.rejects(() => runMutation({ id: 'x', file: 'a.py', startLine: 1, endLine: 2 }, { repoRoot: fs.mkdtempSync(path.join(os.tmpdir(), 't1304-')), run: runShell, timeoutMs: 1000 }), /not a TS\/JS or PowerShell file/);
});

test('t/1304 (TL p/9#1413): a PowerShell run past its cap says TIMEOUT after N s (not UNKNOWN), the default PS cap is 15 minutes, and the file is restored', needPwsh, async () => {
  assert.equal(DEFAULT_PS_CAP_MIN, 15);
  assert.equal(DEFAULT_CAP_MIN, 10, 'the TS default is unchanged');
  const f = fixture();
  try {
    const before = sha(f.abs);
    let t = 0;
    const res = await runMutation(f.packet, { repoRoot: f.r, run: runShell, timeoutMs: 120000, safeWrite: TEST_TREE, now: () => (t += 1_000_000) });   // no capMs: the PowerShell default applies
    assert.equal(res.unknown, true); assert.equal(res.pass, false);
    assert.match(res.line, /^TIMEOUT after \d+ s: mutation=timeout \(0 of \d+ mutants run inside the 900 s cap; the Pester run is slow, this says nothing about the mutation score/);
    assert.doesNotMatch(res.line, /UNKNOWN/);
    assert.equal(sha(f.abs), before);
    t = 0;
    const explicit = await runMutation(f.packet, { repoRoot: f.r, run: runShell, timeoutMs: 120000, safeWrite: TEST_TREE, capMs: 600000, now: () => (t += 1_000_000) });
    assert.match(explicit.line, /inside the 600 s cap/, 'an explicit cap wins');
  } finally { f.done(); }
});

test('offsets (Quality, t/1304 #6055): BOM + CRLF + a section sign and an emoji before AND inside the function give the same sites as the plain LF file, and every slice equals its text', needPwsh, () => {
  const body = (mark) => [
    `# ${mark} header comment`,
    'function Get-Mark {',
    '    param([string]$Mode)',
    `    $a = '${mark}label one'`,
    `    if ($Mode -eq '${mark}wide' -and $a) { return '${mark}big value' }`,
    `    Write-Verbose "${mark} note"`,
    '    return $a',
    '}',
  ];
  const plain = body('S').join('\n') + '\n';
  const exotic = '﻿' + body('§😀').join('\r\n') + '\r\n';
  const range = { startLine: 2, endLine: 8 };
  const a = psSites(plain, range);
  const b = psSites(exotic, range);   // psSites throws if any site's slice differs from the text the parser reported
  assert.ok(a.length >= 8, `sites in the plain version: ${a.length}`);
  assert.equal(b.length, a.length, 'same site count as the LF, BOM-less version');
  assert.deepEqual(b.map((s) => [s.op, s.line]), a.map((s) => [s.op, s.line]));
  const parsed = withParserText(exotic, b);
  for (const s of b) assert.equal(exotic.slice(s.start, s.end), parsed.get(`${s.start}:${s.end}`), `${s.op} line ${s.line}`);
  assert.ok(b.some((s) => exotic.slice(s.start, s.end).includes('§')), 'a site whose own text holds the section sign');
});

function withParserText(source, sites) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1304-'));
  try {
    const file = path.join(dir, 's.ps1');
    fs.writeFileSync(file, Buffer.from(source, 'utf8'));
    const lines = source.split('\n').length;
    const r = spawnSync(process.env.AITRIAD_PWSH || 'pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(import.meta.dirname, 'ps-mutants.ps1'), '-Mode', 'sites', '-Path', file, '-StartLine', '1', '-EndLine', String(lines)], { encoding: 'utf8', maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, r.stderr);
    return new Map(JSON.parse(r.stdout.trim().split(/\r?\n/).pop()).map((s) => [`${s.start}:${s.end}`, s.text]));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// t/2078 (Quality p/375#104 (5)): runMutation passes a .ps1 packet's mutation field to finishSites, like the TS path.
test('t/2078 runMutation (PS): mutation: "all" on a range over the bound runs every site and says so; without it the sample applies', needPwsh, async () => {
  const f = fixture();
  try {
    const opts = { repoRoot: f.r, run: runShell, timeoutMs: 120000, exhaustiveMax: 0, safeWrite: TEST_TREE };
    const all = await runMutation({ ...f.packet, mutation: 'all' }, opts);
    const tail = all.detail[all.detail.length - 1];
    assert.match(tail, /exhaustive: mutation: all/);
    const [, run, sites] = /mutants: (\d+) run of (\d+) sites/.exec(tail);
    assert.equal(run, sites, 'every site ran');
    const sampled = await runMutation(f.packet, opts);
    const t2 = sampled.detail[sampled.detail.length - 1];
    assert.match(t2, /sample, cap 20/);
  } finally { f.done(); }
});
