// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/859: Pester 6.2.0 failed every test on a dev machine while 5.7.1 passed. ci.yml pins PESTER_VERSION; three workflows
// (compliance-live, release-validation, release) installed the latest Pester (6.x). Every workflow that installs Pester must
// install ci.yml's pinned version, and every workflow that builds a Pester configuration must import that version first, so a
// newer Pester preinstalled on the runner cannot be the one that runs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WF_DIR = path.join(ROOT, '.github', 'workflows');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const stripComments = (t) => t.replace(/^\s*#.*$/gm, '');

export function ciPesterVersion(ciText) {
  const m = ciText.match(/^\s+PESTER_VERSION:\s*'(\d+\.\d+\.\d+)'/m);
  return m ? m[1] : null;
}

// Violations for one workflow's text, given the pinned version. Empty = fine.
export function pesterViolations(text, pin) {
  const t = stripComments(text);
  const out = [];
  // A line that starts with the command (optionally after `run:`); not the text inside a log message.
  const installs = t.match(/^\s*(?:run:\s*)?Install-Module\s+Pester\b[^\n]*/gm) ?? [];
  const usesPester = installs.length > 0 || /New-PesterConfiguration|Invoke-Pester\b/.test(t);
  if (!usesPester) return out;
  for (const line of installs) {
    if (!/-RequiredVersion\s+\$env:PESTER_VERSION\b/.test(line)) out.push(`unpinned install: ${line.trim()}`);
  }
  const envPin = [...t.matchAll(/^\s+PESTER_VERSION:\s*'([^']*)'/gm)].map((m) => m[1]);
  if (envPin.length === 0) out.push('no PESTER_VERSION env');
  for (const v of envPin) if (v !== pin) out.push(`PESTER_VERSION '${v}' != ci.yml's '${pin}'`);
  return out;
}

// Each run block (in ANY workflow, ci.yml included since t/885) that builds a Pester configuration, calls Invoke-Pester, or runs a script that does so without
// importing a version itself (`consumers`, paths like scripts/Verify-Config.ps1) imports the pinned version FIRST. Autoload takes the HIGHEST installed Pester,
// and a runner image that preinstalls Pester 6 would run 6.x, the version that fails every test (t/859).
export function importViolations(text, consumers = []) {
  const t = stripComments(text);
  const out = [];
  const blocks = t.split(/^\s*- (?=name:|uses:)/m);
  const triggers = [/New-PesterConfiguration/, /Invoke-Pester\b/, ...consumers.map((c) => new RegExp('\\./' + c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))];   // an INVOCATION (./scripts/x.ps1), not a path-filter glob
  for (const b of blocks) {
    const hits = triggers.map((re) => b.search(re)).filter((i) => i >= 0);
    if (!hits.length) continue;
    const i = Math.min(...hits);
    const j = b.search(/Import-Module\s+Pester\s+-RequiredVersion\s+\$env:PESTER_VERSION\b/);
    if (j < 0 || j > i) out.push(`step without a pinned Import-Module before it uses Pester: ${b.split('\n')[0].trim()}`);
  }
  return out;
}

/**
 * The repo scripts that the workflows run and that use Pester WITHOUT importing a pinned version themselves (so the calling step must). Read from the files:
 * a script referenced as ./scripts/x.ps1 or ./operations/devops/x.ps1 in any workflow that builds a configuration or calls Invoke-Pester and has no
 * `Import-Module Pester -RequiredVersion` of its own.
 */
export function pesterConsumerScripts(workflowTexts, readScript) {
  const found = new Set();
  for (const text of workflowTexts) {
    for (const m of stripComments(text).matchAll(/\.\/((?:scripts|operations\/devops)\/[\w./-]+\.ps1)/g)) found.add(m[1]);
  }
  return [...found].filter((p) => {
    const body = readScript(p);
    return body !== null && /New-PesterConfiguration|Invoke-Pester\b/.test(stripComments(body)) && !/Import-Module\s+Pester\s+-RequiredVersion/.test(body);
  }).sort();
}

const PIN = ciPesterVersion(read(path.join(WF_DIR, 'ci.yml')));
const workflows = fs.readdirSync(WF_DIR).filter((f) => /\.ya?ml$/.test(f));

test('t/859: ci.yml carries a PESTER_VERSION pin, and it is 5.x', () => {
  assert.ok(PIN, 'ci.yml PESTER_VERSION not found');
  assert.match(PIN, /^5\./, 'Pester 6.x is not supported (t/859)');
});

test('t/859: every workflow that installs or runs Pester installs ci.yml\'s pinned version', () => {
  for (const f of workflows) {
    assert.deepEqual(pesterViolations(read(path.join(WF_DIR, f)), PIN), [], f);
  }
});

test('t/859: the three formerly unpinned workflows import the pinned Pester before building a configuration', () => {
  for (const f of ['compliance-live.yml', 'release-validation.yml', 'release.yml']) {
    const t = read(path.join(WF_DIR, f));
    assert.match(t, /New-PesterConfiguration/, `${f} still runs Pester`);
    assert.deepEqual(importViolations(t), [], f);
  }
});

test('t/859: the old unpinned shape and broken variants are violations', () => {
  const good = read(path.join(WF_DIR, 'release.yml'));
  const variants = {
    'unpinned install': good.replace(/Install-Module Pester -RequiredVersion \$env:PESTER_VERSION/, 'Install-Module Pester'),
    'other version': good.replace(/PESTER_VERSION: '5\.7\.1'/, "PESTER_VERSION: '6.2.0'"),
    'no env pin': good.replace(/^\s+PESTER_VERSION: '5\.7\.1'\n/m, ''),
  };
  for (const [label, text] of Object.entries(variants)) {
    assert.notEqual(text, good, `${label}: applied`);
    assert.ok(pesterViolations(text, PIN).length > 0, `${label}: expected a violation`);
  }
  const noImport = good.replace(/^\s+Import-Module Pester -RequiredVersion[^\n]*\n/m, '');
  assert.notEqual(noImport, good, 'no import: applied');
  assert.ok(importViolations(noImport).length > 0, 'no import: expected a violation');
});

// ── t/885 (Quality's catch on #5686): ci.yml and every other workflow import the pinned Pester before using it ──
const readScript = (p) => { try { return read(path.join(ROOT, p)); } catch { return null; } };
const ALL = workflows.map((f) => [f, read(path.join(WF_DIR, f))]);
const CONSUMERS = pesterConsumerScripts(ALL.map(([, t]) => t), readScript);

test('t/885: EVERY workflow imports the pinned Pester before it builds a configuration, calls Invoke-Pester, or runs a script that does', () => {
  for (const [f, text] of ALL) assert.deepEqual(importViolations(text, CONSUMERS), [], f);
});

test('t/885: ci.yml has an import in the test-powershell shard step AND the verify-config step (the two places it relied on autoload)', () => {
  const ci = stripComments(read(path.join(WF_DIR, 'ci.yml')));
  const imports = ci.match(/Import-Module\s+Pester\s+-RequiredVersion\s+\$env:PESTER_VERSION\s+-Force\s+-ErrorAction\s+Stop/g) ?? [];
  assert.ok(imports.length >= 2, `expected at least two pinned imports in ci.yml, found ${imports.length}`);
  assert.deepEqual(importViolations(read(path.join(WF_DIR, 'ci.yml')), CONSUMERS), []);
});

test('t/885 red arms: ci.yml as it was (no import in the shard step, or none before Verify-Config.ps1) is a violation', () => {
  const ci = read(path.join(WF_DIR, 'ci.yml'));
  const imp = /^[ \t]*Import-Module Pester -RequiredVersion \$env:PESTER_VERSION -Force -ErrorAction Stop[^\n]*\n/gm;
  const lines = [...ci.matchAll(imp)];
  assert.ok(lines.length >= 2, 'fixture: two imports in ci.yml');
  // dropping the shard step's import (the first one) is caught
  const noShard = ci.slice(0, lines[0].index) + ci.slice(lines[0].index + lines[0][0].length);
  assert.ok(importViolations(noShard, CONSUMERS).some((v) => /test-powershell|Run Pester|shard/i.test(v) || v.length > 0), 'shard import dropped');
  assert.equal(importViolations(noShard, CONSUMERS).length, 1);
  // dropping the verify-config import is caught ONLY because Verify-Config.ps1 is a known consumer
  const last = lines[lines.length - 1];
  const noVerify = ci.slice(0, last.index) + ci.slice(last.index + last[0].length);
  // EXPLICIT consumer list: whether Verify-Config.ps1 is still derived as a consumer depends on whether the script imports its own pin (PowerShell's #5683 does),
  // and this arm must pass either way. The derivation itself is covered by the fixture test below.
  assert.equal(importViolations(noVerify, ['scripts/Verify-Config.ps1']).length, 1, 'verify-config import dropped');
  assert.equal(importViolations(noVerify, []).length, 0, 'without the consumer list the script call is invisible (why the list is derived)');
  // an import AFTER the use is as bad as none
  const late = 'steps:\n      - name: x\n        run: |\n          $c = New-PesterConfiguration\n          Import-Module Pester -RequiredVersion $env:PESTER_VERSION -Force\n';
  assert.equal(importViolations(late).length, 1);
});

test('t/885: a script that imports its own pinned Pester is not a consumer; one that does not is', () => {
  const read2 = (p) => ({ 'scripts/a.ps1': '$c = New-PesterConfiguration', 'scripts/b.ps1': 'Import-Module Pester -RequiredVersion 5.7.1\n$c = New-PesterConfiguration', 'scripts/c.ps1': 'Write-Host hi' })[p] ?? null;
  const wf = ['      - name: x\n        run: |\n          ./scripts/a.ps1\n          ./scripts/b.ps1\n          ./scripts/c.ps1\n          ./scripts/missing.ps1\n'];
  assert.deepEqual(pesterConsumerScripts(wf, read2), ['scripts/a.ps1']);
});
