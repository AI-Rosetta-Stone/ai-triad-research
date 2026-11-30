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

// For workflows outside ci.yml: each run block that builds a Pester configuration imports the pinned version first.
export function importViolations(text) {
  const t = stripComments(text);
  const out = [];
  const blocks = t.split(/^\s*- (?=name:|uses:)/m);
  for (const b of blocks) {
    const i = b.indexOf('New-PesterConfiguration');
    if (i < 0) continue;
    const j = b.search(/Import-Module\s+Pester\s+-RequiredVersion\s+\$env:PESTER_VERSION\b/);
    if (j < 0 || j > i) out.push(`step without a pinned Import-Module before New-PesterConfiguration: ${b.split('\n')[0].trim()}`);
  }
  return out;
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
