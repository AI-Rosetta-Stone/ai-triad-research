// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3527: the BuildKit cache is a mutable GHCR tag that any run with `packages: write` can overwrite (no branch scoping, unlike
// the Actions cache). So a build whose image ships (container.yml, and base-image.yml outside pull requests) imports no cache.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (name) => fs.readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8').replace(/\r\n/g, '\n').replace(/^\s*#.*$/gm, '');
const PR_ONLY = /^\s*cache-from: \$\{\{ github\.event_name == 'pull_request' && '[^']*' \|\| '' \}\}$/;

/** Violations: any cache import a publishing build could reach. Empty = fine. */
export function importViolations(name, text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!/cache-from|--cache-from/.test(line)) continue;
    if (name === 'base-image.yml' && PR_ONLY.test(line)) continue;
    out.push(`${name}: a shipping build imports a cache: ${line.trim()}`);
  }
  return out;
}

for (const name of ['container.yml', 'base-image.yml']) {
  test(`t/3527: ${name} imports no cache into an image that ships`, () => {
    assert.deepEqual(importViolations(name, read(name)), []);
  });
}

test('t/3527: the rule fails on an added or widened import', () => {
  const added = read('container.yml') + '\n          cache-from: type=registry,ref=example:tag\n';
  assert.equal(importViolations('container.yml', added).length, 1);
  const widened = read('base-image.yml').replace("github.event_name == 'pull_request' && 'type=registry", "github.event_name != 'x' && 'type=registry");
  assert.notEqual(widened, read('base-image.yml'));
  assert.equal(importViolations('base-image.yml', widened).length, 1);
});

test('t/3527: container.yml writes no registry cache either (nothing reads an app cache)', () => {
  assert.doesNotMatch(read('container.yml'), /cache-to|buildcache/);
});

// A version listing is paged: the pinned tag drops off page one as cache writes add versions, and website builds fail.
test('t/3527: the base-image check asks for the pinned tag and digest, never a version listing', () => {
  const text = read('container.yml');
  assert.doesNotMatch(text, /packages\/container\/ai-triad-base\/versions/);
  assert.match(text, /for ref in "\$IMAGE:\$TAG" "\$IMAGE@\$DIGEST"; do\s+if ! docker buildx imagetools inspect "\$ref"/);
});

test('t/3527: the base cache is written only from main, outside pull requests', () => {
  assert.match(read('base-image.yml'), /cache-to: \$\{\{ github\.event_name != 'pull_request' && github\.ref == 'refs\/heads\/main' && '/);
});
