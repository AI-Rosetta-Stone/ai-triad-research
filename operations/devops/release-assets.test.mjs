// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3677: release assets must have unique names, and the module goes up as one zip.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assetProblems, filePatterns } from './release-assets.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RELEASE = path.resolve(HERE, '..', '..', '.github', 'workflows', 'release.yml');
const text = fs.readFileSync(RELEASE, 'utf8').replace(/\r\n/g, '\n');

function artifacts(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-assets-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), 'x');
  }
  return root;
}

const GOOD = ['artifacts/AITriad-Module-1.2.3.zip', 'artifacts/AITriad-macOS/app.dmg', 'artifacts/AITriad-Windows/app.exe', 'artifacts/AITriad-Linux/app.AppImage', 'artifacts/AITriad-Linux/app.deb'];

test('the real workflow attaches the module as one zip, never its loose files', () => {
  assert.deepEqual(filePatterns(text), ['artifacts/AITriad-Module-*.zip', 'artifacts/AITriad-macOS/**', 'artifacts/AITriad-Windows/**', 'artifacts/AITriad-Linux/**']);
  assert.match(text, /zip -qr "AITriad-Module-\$\{RELEASE_VERSION\}\.zip" AITriad\b/);
});

test('the name check runs after the zip is made and before the release step', () => {
  const at = (s) => text.indexOf(s);
  assert.ok(at('- name: Pack the PowerShell module') > 0);
  assert.ok(at('- name: Pack the PowerShell module') < at('node operations/devops/release-assets.mjs .github/workflows/release.yml'));
  assert.ok(at('node operations/devops/release-assets.mjs') < at('- name: Create GitHub Release'));
});

test('the module artifact keeps its dot files (.aitriad.json), so the zip matches the PSGallery copy', () => {
  const step = text.slice(text.indexOf('- name: Upload module artifact'), text.indexOf('- name: Publish to PSGallery'));
  assert.match(step, /^\s+include-hidden-files: true$/m);
});

test('unique names pass, through the command line the workflow uses', (t) => {
  const root = artifacts(t, GOOD);
  const r = spawnSync(process.execPath, [path.join(HERE, 'release-assets.mjs'), RELEASE], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('two files with one name fail, ignoring case, with both paths named', (t) => {
  const root = artifacts(t, [...GOOD, 'artifacts/AITriad-macOS/sub/APP.EXE']);
  const problems = assetProblems(filePatterns(text), root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /AITriad-macOS\/sub\/APP\.EXE/);
  assert.match(problems[0], /AITriad-Windows\/app\.exe/);
  const r = spawnSync(process.execPath, [path.join(HERE, 'release-assets.mjs'), RELEASE], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 1);
});

test('a missing zip and an unsupported pattern are not passed silently', (t) => {
  const root = artifacts(t, GOOD.slice(1));
  assert.match(assetProblems(filePatterns(text), root).join('\n'), /AITriad-Module-\*\.zip' matches no file/);
  assert.throws(() => assetProblems(['artifacts/*/x'], root), /unsupported pattern/);
  assert.deepEqual(assetProblems([], root), ['no `files:` patterns found']);
});
