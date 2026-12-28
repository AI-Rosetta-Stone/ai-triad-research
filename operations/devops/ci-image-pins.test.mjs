// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2387 (t/2381 P1): the PIN test. Every workflow and Dockerfile line that makes CI pull a container image must be pinned by a literal digest, or listed in the baseline of
// .github/ci/image-sources.json with a reason; an image the pull script handles must use the listed digest everywhere. No new unpinned pull site, ever.
// Run: node --test operations/devops/ci-image-pins.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findPullSites, checkSites, validateSourcesData, isDigestPinned } from './ci-image-pins.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, '.github', 'ci', 'image-sources.json'), 'utf8'));
const D = 'sha256:' + 'b'.repeat(64);

// ---- the real repository ----
function repoFiles() {
  const out = execFileSync('git', ['-C', ROOT, 'ls-files', '.github/workflows', '.github/actions', '*Dockerfile*'], { encoding: 'utf8' });
  return out.split('\n').filter(Boolean);
}
const REAL_SITES = repoFiles().flatMap((f) => findPullSites(f, fs.readFileSync(path.join(ROOT, f), 'utf8')));

test('the data file is valid (ids, digests, at least two sources per image, reasons on every baseline entry)', () => {
  assert.deepEqual(validateSourcesData(DATA), []);
  const buildkit = DATA.images.find((i) => i.id === 'buildkit');
  assert.deepEqual(buildkit.sources.map((s) => `${s.registry}${s.status ? ' (' + s.status + ')' : ''}`), ['mirror.gcr.io', 'docker.io', 'ghcr.io (planned)'], 'TL order t/2381#3: mirror, Hub, our own GHCR copy last');
});

test('the scan sees the repository: workflows and Dockerfiles, and finds the known pull sites (it is not vacuous)', () => {
  assert.ok(REAL_SITES.length >= 20, `found ${REAL_SITES.length} sites`);
  for (const kind of ['docker-pull', 'driver-opts', 'from', 'syntax']) assert.ok(REAL_SITES.some((s) => s.kind === kind), `no ${kind} site found: the scanner or the file list is broken`);
  assert.ok(REAL_SITES.some((s) => s.file === '.github/workflows/ci.yml' && s.kind === 'driver-opts' && s.pinned), 'ci.yml buildkit driver-opts is pinned');
});

test('NO new unpinned pull site: every workflow or Dockerfile pull is digest-pinned or in the baseline; no stale baseline entry; no listed image at a different digest', () => {
  const r = checkSites(REAL_SITES, DATA);
  const show = (xs) => xs.map((s) => `${s.file}:${s.line ?? '?'} [${s.kind}] ${s.text ?? ''}`).join('\n  ');
  assert.deepEqual(r.unpinned.map((s) => `${s.file}:${s.line} ${s.text}`), [], `unpinned pull site(s) not in the baseline. Pin each by digest, or (a reviewed exception) add it to knownUnpinned with a reason:\n  ${show(r.unpinned)}`);
  assert.deepEqual(r.stale.map((k) => `${k.file} ${k.text}`), [], 'baseline entries that match no line any more (remove them: the baseline only shrinks)');
  assert.deepEqual(r.listedButUnpinned.map((s) => `${s.file}:${s.line}`), [], 'baseline entries whose site is pinned now (remove them)');
  assert.deepEqual(r.drift.map((s) => `${s.file}:${s.line} ${s.ref} (wanted ${s.wanted})`), [], 'a pinned site for a listed image uses another digest than .github/ci/image-sources.json');
});

// t/3211: every workflow takes these two images from ci-image-sources, so a hand-written pull (pinned or not) is a regression.
const workflowText = () => repoFiles().filter((f) => f.startsWith('.github/workflows/')).map((f) => ({ f, lines: fs.readFileSync(path.join(ROOT, f), 'utf8').split(/\r?\n/) }));

test('no workflow names a buildkit or binfmt image itself: they come from ci-image-sources', () => {
  const hits = workflowText().flatMap(({ f, lines }) => lines.map((l, i) => ({ at: `${f}:${i + 1}`, l })).filter(({ l }) => !l.trim().startsWith('#') && /moby\/buildkit|tonistiigi\/binfmt/.test(l)));
  assert.deepEqual(hits.map((h) => h.at), []);
});

test('every setup-qemu-action step passes the image ci-image-sources pulled (its default is a floating Docker Hub tag), and that job asks for it', () => {
  let found = 0;
  for (const { f, lines } of workflowText()) {
    lines.forEach((l, i) => {
      if (!/uses:\s*docker\/setup-qemu-action@/.test(l)) return;
      found++;
      assert.equal(lines.slice(i + 1, i + 3).map((x) => x.trim()).join(' | '), 'with: | image: ${{ steps.image_sources.outputs.binfmt-image }}', `${f}:${i + 1}`);
      assert.ok(lines.slice(0, i).some((x) => x.trim() === "binfmt: 'true'"), `${f}: ci-image-sources is not asked for binfmt before QEMU`);
    });
  }
  assert.ok(found >= 1, 'no setup-qemu-action found: the scan is broken');
});

test('base-image.yml and container.yml run ci-image-sources and hand its buildkit image and config to setup-buildx', () => {
  for (const name of ['base-image.yml', 'container.yml']) {
    const s = fs.readFileSync(path.join(ROOT, '.github', 'workflows', name), 'utf8');
    assert.match(s, /id: image_sources\r?\n\s+uses: \.\/\.github\/actions\/ci-image-sources/, name);
    assert.match(s, /driver-opts: image=\$\{\{ steps\.image_sources\.outputs\.buildkit-image \}\}\r?\n\s+buildkitd-config: \$\{\{ steps\.image_sources\.outputs\.buildkitd-config \}\}/, name);
  }
});

// ---- the scanner and the checker, on synthetic input ----
const WF = '.github/workflows/x.yml';
test('findPullSites: every kind of pull site, pinned or not; comments and scratch/stage FROMs are not sites', () => {
  const wf = [
    '      # docker pull foo:latest is only a comment',
    '        run: docker pull "ghcr.io/o/i:tag"',
    `          if docker pull mirror.gcr.io/moby/buildkit@${D}; then break; fi`,
    '          driver-opts: image=moby/buildkit:buildx-stable-1',
    `          driver-opts: image=mirror.gcr.io/moby/buildkit@${D}`,
    '      - uses: docker://alpine:3.20',
    '        image: ${{ env.IMG }}',
    '        docker pull --quiet "$X"',
  ].join('\n');
  const s = findPullSites(WF, wf);
  assert.deepEqual(s.map((x) => [x.kind, x.pinned]), [['docker-pull', false], ['docker-pull', true], ['driver-opts', false], ['driver-opts', true], ['docker-uses', false], ['image-key', false], ['docker-pull', false]]);
  assert.equal(s[0].ref, 'ghcr.io/o/i:tag'); assert.equal(s[1].ref, `mirror.gcr.io/moby/buildkit@${D}`); assert.equal(s[6].ref, '$X');
  const df = ['# syntax=docker/dockerfile:1.7', 'FROM python:3.12-slim', `FROM node:26@${D} AS builder`, 'FROM scratch', 'FROM builder AS test', 'FROM --platform=linux/amd64 ${BASE} AS run', '# FROM commented'].join('\n');
  const d = findPullSites('app/Dockerfile', df);
  assert.deepEqual(d.map((x) => [x.kind, x.ref, x.pinned]), [['syntax', 'docker/dockerfile:1.7', false], ['from', 'python:3.12-slim', false], ['from', `node:26@${D}`, true], ['from', '${BASE}', false]]);
  assert.deepEqual(findPullSites('docs/readme.md', 'docker pull x'), [], 'only workflows and Dockerfiles');
});

test('isDigestPinned wants a literal 64-hex sha256, not a tag, an expression or a short digest', () => {
  assert.equal(isDigestPinned(`a/b@${D}`), true);
  for (const r of ['a/b:1.2', 'a/b@${{ steps.x.outputs.digest }}', 'a/b@sha256:abc123', '$IMAGE']) assert.equal(isDigestPinned(r), false, r);
});

test('checkSites: a new unpinned site fails; a baseline entry covers an identical line; a stale entry and a drifted digest are reported', () => {
  const data = { images: [{ id: 'bk', digest: D, retag: 'x:y', sources: [{ registry: 'mirror.gcr.io', repository: 'moby/buildkit' }, { registry: 'docker.io', repository: 'moby/buildkit' }] }], knownUnpinned: [{ file: WF, kind: 'docker-pull', text: 'run: docker pull "$IMAGE"', reason: 'r' }, { file: WF, kind: 'docker-pull', text: 'gone', reason: 'r' }] };
  const sites = findPullSites(WF, ['run: docker pull "$IMAGE"', 'run: docker pull "ghcr.io/o/new:tag"', `run: docker pull mirror.gcr.io/moby/buildkit@sha256:${'c'.repeat(64)}`, `run: docker pull docker.io/moby/buildkit@${D}`].join('\n'));
  const r = checkSites(sites, data);
  assert.deepEqual(r.unpinned.map((s) => s.ref), ['ghcr.io/o/new:tag']);
  assert.deepEqual(r.stale.map((k) => k.text), ['gone']);
  assert.deepEqual(r.drift.map((s) => s.image), ['bk']);
  assert.deepEqual(r.listedButUnpinned, []);
  const pinnedNow = checkSites(findPullSites(WF, `run: docker pull "ghcr.io/o/x@${D}"`), { ...data, knownUnpinned: [{ file: WF, kind: 'docker-pull', text: `run: docker pull "ghcr.io/o/x@${D}"`, reason: 'r' }] });
  assert.equal(pinnedNow.listedButUnpinned.length, 1, 'a baseline entry that is pinned now is reported');
});

test('validateSourcesData refuses a bad file: no fallback source, a short digest, all-planned, a baseline entry without a reason', () => {
  const ok = { version: 1, images: [{ id: 'a', digest: D, retag: 'x/a:y', sources: [{ registry: 'r.io', repository: 'a/b' }, { registry: 's.io', repository: 'a/b' }] }], knownUnpinned: [] };
  assert.deepEqual(validateSourcesData(ok), []);
  const bad = (m) => validateSourcesData({ ...ok, images: [{ ...ok.images[0], ...m }] });
  assert.match(bad({ sources: [{ registry: 'r.io', repository: 'a/b' }] }).join(), /at least two sources/);
  assert.match(bad({ digest: 'sha256:abc' }).join(), /"digest" must be sha256/);
  assert.match(bad({ sources: [{ registry: 'r.io', repository: 'a/b', status: 'planned' }, { registry: 's.io', repository: 'a/b', status: 'planned' }] }).join(), /every source is planned/);
  assert.match(validateSourcesData({ ...ok, knownUnpinned: [{ file: 'f', kind: 'k', text: 't', reason: ' ' }] }).join(), /needs file, kind, text and a reason/);
  assert.match(validateSourcesData({ version: 2 }).join(), /"version": 1/);
});

test('findPullSites: line numbers are 1-based; only .yml/.yaml under .github/workflows or .github/actions count; blank lines are skipped', () => {
  const s = findPullSites(WF, ['', '', 'run: docker pull "a/b:1"'].join('\n'));
  assert.equal(s.length, 1); assert.equal(s[0].line, 3); assert.equal(s[0].file, WF);
  assert.deepEqual(findPullSites('.github/workflows/x.md', 'run: docker pull a/b:1'), []);
  assert.deepEqual(findPullSites('.github/other/x.yml', 'run: docker pull a/b:1'), []);
  assert.equal(findPullSites('.github/actions/y/action.yaml', 'run: docker pull a/b:1').length, 1);
  assert.equal(findPullSites('.github\\workflows\\x.yml','run: docker pull a/b:1')[0].file, WF, 'a Windows path is normalised');
});

test('validateSourcesData: each fault gets its own exact message', () => {
  const D2 = 'sha256:' + 'd'.repeat(64);
  const img = (m) => ({ id: 'a', digest: D2, retag: 'x/a:y', sources: [{ registry: 'r.io', repository: 'a/b' }, { registry: 's.io', repository: 'a/b' }], ...m });
  const v = (images, extra = {}) => validateSourcesData({ version: 1, images, ...extra });
  assert.deepEqual(validateSourcesData(null), ['the data file must be an object with "version": 1']);
  assert.deepEqual(validateSourcesData({ version: 1 }), ['"images" must be a non-empty array']);
  assert.deepEqual(v([]), ['"images" must be a non-empty array']);
  assert.deepEqual(v([null]), ['images[0] is not an object']);
  assert.deepEqual(v([img({ id: 'Bad Id' })]), ['images[0] (Bad Id): "id" must be lowercase letters, digits and dashes']);
  assert.deepEqual(v([img(), img()]), ['images[1] (a): duplicate id']);
  assert.deepEqual(v([img({ retag: 'nocolon' })]), ['images[0] (a): "retag" must be a local name:tag']);
  assert.deepEqual(v([img({ sources: [{ registry: 'BAD HOST', repository: 'a/b' }, { registry: 's.io', repository: 'a/b' }] })]), ['images[0] (a).sources[0]: bad "registry"']);
  assert.deepEqual(v([img({ sources: [{ registry: 'r.io', repository: 'A B' }, { registry: 's.io', repository: 'a/b' }] })]), ['images[0] (a).sources[0]: bad "repository"']);
  assert.deepEqual(v([img({ sources: [{ registry: 'r.io', repository: 'a/b', status: 'maybe' }, { registry: 's.io', repository: 'a/b', status: 'active' }] })]), ['images[0] (a).sources[0]: "status" is "planned" or "active"']);
  assert.deepEqual(v([img()], { knownUnpinned: [{ file: 'f', kind: 'k', text: 't' }] }), ['knownUnpinned[0] needs file, kind, text and a reason']);
  assert.deepEqual(v([img()], { knownUnpinned: [{ file: 'f', kind: 'k', text: 't', reason: 'why' }] }), []);
});

// ---- t/2414 (t/2381 P2b): the Dockerfile frontend is pinned by digest, the same ref in every Dockerfile that has one ----
test('both prod Dockerfiles carry the SAME digest-pinned `# syntax=` frontend, and no baseline entry excuses a syntax line any more', () => {
  const files = ['taxonomy-editor/Dockerfile', 'deploy/azure/Dockerfile.base'];
  const refs = files.map((f) => {
    const first = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n').split('\n')[0];
    const m = /^#\s*syntax\s*=\s*(\S+)$/.exec(first);
    assert.ok(m, `${f}: line 1 must be the # syntax= directive`);
    return m[1];
  });
  for (const [i, r] of refs.entries()) assert.match(r, /^docker\/dockerfile:\d+(?:\.\d+)*@sha256:[0-9a-f]{64}$/, `${files[i]}: the frontend must be pinned by digest, got ${r}`);
  assert.equal(refs[0], refs[1], 'one digest for both Dockerfiles (a drift would build the image and its base with two different frontends)');
  assert.deepEqual((DATA.knownUnpinned ?? []).filter((k) => k.kind === 'syntax'), [], 'the ratchet: the baseline lists no syntax line (a floating one would also fail the no-new-unpinned-site test)');
  assert.ok(REAL_SITES.filter((s) => s.kind === 'syntax').every((s) => s.pinned), 'every syntax site found in the repo is pinned');
  assert.equal(REAL_SITES.filter((s) => s.kind === 'syntax').length >= 2, true, 'both syntax sites are seen by the scanner');
});
