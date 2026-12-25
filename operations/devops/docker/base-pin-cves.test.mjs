// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/605: route a base-pin drift to an issue or a PR by whether a fixed CVE reaches the shipped image.
// Fixtures: drift with no CVE (issue), an npm-only CVE (issue), a runtime-image CVE (pr), every failure
// (pr, undecidable, named), plus the strip-list drift pin against taxonomy-editor/Dockerfile.
// Run: node --test operations/devops/docker/base-pin-cves.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodeOs from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  classify, classifyVuln, cveSection, fixedVulns, missingOutputKeys, outputLines, parseRuntimeRemovals, scanBoth, scanFailure,
  STRIP_PACKAGES, STRIP_PATHS, VULN_ID,
} from './base-pin-cves.mjs';

const DOCKERFILE = fileURLToPath(new URL('../../../taxonomy-editor/Dockerfile', import.meta.url));
const D1 = `sha256:${'1'.repeat(64)}`;
const D2 = `sha256:${'2'.repeat(64)}`;

const report = (...results) => ({ SchemaVersion: 2, ArtifactName: 'x', Results: results });
const os = (...v) => ({ Target: 'ai-triad-base (debian 13.2)', Class: 'os-pkgs', Type: 'debian', Vulnerabilities: v });
const lang = (...v) => ({ Target: 'Node.js', Class: 'lang-pkgs', Type: 'node-pkg', Vulnerabilities: v });
const vuln = (id, pkg, pkgPath) => ({ VulnerabilityID: id, PkgName: pkg, ...(pkgPath ? { PkgPath: pkgPath } : {}), Severity: 'HIGH' });
const NPM_TAR = vuln('CVE-2026-73566', 'tar', 'usr/local/lib/node_modules/npm/node_modules/tar/package.json');
const OPENSSL = vuln('CVE-2026-14456', 'openssl');

// ---- condition (1): the strip list is pinned to the Dockerfile's runtime stage ----
test('DRIFT PIN: STRIP_PATHS and STRIP_PACKAGES equal the runtime stage removals in taxonomy-editor/Dockerfile', () => {
  const parsed = parseRuntimeRemovals(fs.readFileSync(DOCKERFILE, 'utf8'));
  assert.ok(parsed, 'no `FROM ... AS runtime` stage found');
  assert.deepEqual(parsed.paths, [...STRIP_PATHS].sort(),
    'the runtime stage removes different paths than base-pin-cves.mjs STRIP_PATHS: update the list (and re-think the routing) with the Dockerfile change');
  assert.deepEqual(parsed.packages, [...STRIP_PACKAGES].sort(),
    'the runtime stage purges different packages than STRIP_PACKAGES: update the list with the Dockerfile change');
  assert.ok(parsed.paths.includes('/usr/local/lib/node_modules/npm'), 'the npm strip (t/3135) is the reason npm CVEs are build-only');
});

test('the parser sees a new strip, a removed one, a purge, and only the runtime stage', () => {
  const base = 'FROM node AS builder\nRUN rm -rf /build-only\nFROM ghcr.io/x/base:1@sha256:a AS runtime\n';
  assert.deepEqual(parseRuntimeRemovals(`${base}RUN rm -rf /usr/local/lib/node_modules/npm \\\n    /usr/local/bin/npx \\\n  && echo ok\n`),
    { paths: ['/usr/local/bin/npx', '/usr/local/lib/node_modules/npm'], packages: [] });
  assert.deepEqual(parseRuntimeRemovals(`${base}RUN apt-get purge -y --allow-remove-essential apt libapt-pkg7.0 && rm -rf /var/lib/apt\n# rm -rf /commented\n`),
    { paths: ['/var/lib/apt'], packages: ['apt', 'libapt-pkg7.0'] });
  assert.deepEqual(parseRuntimeRemovals(`${base}USER x\n`), { paths: [], packages: [] }, 'the builder stage rm does not count');
  assert.equal(parseRuntimeRemovals('FROM x AS builder\n'), null);
});

// ---- classification ----
test('classifyVuln: npm-bundled = build-only; OS package = runtime, unless purged; app node_modules = runtime', () => {
  assert.equal(classifyVuln({ id: 'a', pkg: 'tar', pkgPath: 'usr/local/lib/node_modules/npm/node_modules/tar/package.json', cls: 'lang-pkgs' }), 'build-only');
  assert.equal(classifyVuln({ id: 'a', pkg: 'openssl', cls: 'os-pkgs' }), 'runtime');
  assert.equal(classifyVuln({ id: 'a', pkg: 'apt', cls: 'os-pkgs' }), 'build-only');
  // t/1732: the runtime stage purges curl and libcurl4t64 but KEEPS libcurl3t64-gnutls (git over https links it).
  assert.equal(classifyVuln({ id: 'a', pkg: 'curl', cls: 'os-pkgs' }), 'build-only');
  assert.equal(classifyVuln({ id: 'a', pkg: 'libcurl4t64', cls: 'os-pkgs' }), 'build-only');
  assert.equal(classifyVuln({ id: 'a', pkg: 'libcurl3t64-gnutls', cls: 'os-pkgs' }), 'runtime');
  assert.equal(classifyVuln({ id: 'a', pkg: 'undici', pkgPath: 'app/node_modules/undici/package.json', cls: 'lang-pkgs' }), 'runtime');
  // Segment boundary: npm-foo is not under npm/.
  assert.equal(classifyVuln({ id: 'a', pkg: 'x', pkgPath: 'usr/local/lib/node_modules/npm-foo/package.json', cls: 'lang-pkgs' }), 'runtime');
  assert.match(classifyVuln({ id: 'a', pkg: 'x', cls: 'lang-pkgs' }).undecidable, /no PkgPath/);
  assert.match(classifyVuln({ id: 'a', pkg: 'x', cls: 'secret' }).undecidable, /unknown result class/);
});

test('fixedVulns: in the pinned scan and not the latest; still-present CVEs are not fixed', () => {
  const pinned = report(os(OPENSSL, vuln('CVE-1', 'zlib')), lang(NPM_TAR));
  const latest = report(os(vuln('CVE-1', 'zlib')));
  assert.deepEqual(fixedVulns(pinned, latest).map((v) => v.id).sort(), ['CVE-2026-14456', 'CVE-2026-73566']);
});

// ---- the four fixtures the ticket names ----
test('fixture: drift with no CVE fixed -> issue', () => {
  const r = report(os(vuln('CVE-1', 'zlib')));
  assert.deepEqual(classify({ reports: { pinned: r, latest: r } }), { route: 'issue', undecidable: [], runtime: [], buildOnly: [] });
  assert.equal(classify({ reports: { pinned: report(), latest: report() } }).route, 'issue', 'no Results at all');
});

test('fixture: an npm-only CVE (the #5504 case) -> issue', () => {
  const c = classify({ reports: { pinned: report(lang(NPM_TAR)), latest: report() } });
  assert.deepEqual(c, { route: 'issue', undecidable: [], runtime: [], buildOnly: ['CVE-2026-73566'] });
});

test('fixture: a runtime-image CVE (OS package) -> pr', () => {
  const c = classify({ reports: { pinned: report(os(OPENSSL), lang(NPM_TAR)), latest: report() } });
  assert.deepEqual(c, { route: 'pr', undecidable: [], runtime: ['CVE-2026-14456'], buildOnly: ['CVE-2026-73566'] });
});

test('a CVE both in npm and in the runtime counts as runtime only', () => {
  const both = vuln('CVE-9', 'tar', 'app/node_modules/tar/package.json');
  const c = classify({ reports: { pinned: report(lang(NPM_TAR, { ...both, VulnerabilityID: 'CVE-2026-73566' })), latest: report() } });
  assert.deepEqual([c.route, c.runtime, c.buildOnly], ['pr', ['CVE-2026-73566'], []]);
});

// ---- condition (2): every failure is undecidable -> pr, named ----
function fakeTrivy(plan) {
  const calls = [];
  const trivy = (args) => {
    calls.push(args.join(' '));
    if (args.includes('--download-db-only')) return plan.db ?? { status: 0, stdout: '', stderr: '' };
    const which = args.at(-1).endsWith(D1.slice(7)) ? 'pinned' : 'latest';
    return plan[which] ?? { status: 0, stdout: JSON.stringify(report()), stderr: '' };
  };
  trivy.calls = calls;
  return trivy;
}
const scanned = (plan) => classify(scanBoth({ pinnedDigest: D1, latestDigest: D2, trivy: fakeTrivy(plan) }));

for (const [name, plan, re] of [
  ['the Trivy DB download fails', { db: { status: 1, stderr: 'FATAL failed to download vulnerability DB: 429' } }, /^trivy-db-download: FATAL failed to download vulnerability DB: 429 \(after 3 attempts\)$/],
  ['the Trivy DB download times out', { db: { timedOut: true } }, /^trivy-db-download: timed out \(after 3 attempts\)$/],
  ['the pinned image pull fails', { pinned: { status: 1, stderr: 'unable to find the specified image: MANIFEST_UNKNOWN' } }, /^image-pull:pinned: /],
  ['the latest scan times out', { latest: { timedOut: true } }, /^scan-timeout:latest$/],
  ['the scan errors otherwise', { latest: { status: 2, stderr: 'panic: runtime error' } }, /^scan-failed:latest \(exit 2\): panic: runtime error$/],
  ['the JSON does not parse', { pinned: { status: 0, stdout: '{not json' } }, /^json-unparseable:pinned: /],
  ['the JSON is not a Trivy report', { latest: { status: 0, stdout: '{"foo":1}' } }, /^unreadable report: not a Trivy JSON report/],
  ['a finding has no PkgPath', { pinned: { status: 0, stdout: JSON.stringify(report(lang(vuln('CVE-7', 'x')))) } }, /^CVE-7 in x has no PkgPath/],
]) {
  test(`undecidable -> pr, and named: ${name}`, () => {
    const c = scanned(plan);
    assert.equal(c.route, 'pr');
    assert.ok(c.undecidable.some((u) => re.test(u)), c.undecidable.join(' | '));
  });
}

test('the DB download retries 3 times, 15 s apart, and a later success scans normally', () => {
  let n = 0;
  const pauses = [];
  const trivy = (args) => {
    if (args.includes('--download-db-only')) { n++; return n < 3 ? { status: 1, stderr: 'net' } : { status: 0 }; }
    return { status: 0, stdout: JSON.stringify(report()) };
  };
  const c = classify(scanBoth({ pinnedDigest: D1, latestDigest: D2, trivy, pause: (ms) => pauses.push(ms) }));
  assert.equal(n, 3);
  assert.deepEqual(pauses, [15000, 15000]);
  assert.equal(c.route, 'issue');
});

test('a bad digest is never scanned (it would be an injection into the image ref)', () => {
  const trivy = fakeTrivy({});
  const c = classify(scanBoth({ pinnedDigest: 'sha256:abc; rm -rf /', latestDigest: D2, trivy }));
  assert.equal(c.route, 'pr');
  assert.match(c.undecidable[0], /^bad-digest:pinned/);
  assert.equal(trivy.calls.filter((x) => x.includes('rm -rf')).length, 0);
});

test('the scan argv: same scope as the gate (HIGH/CRITICAL, fixable, vuln scanner), DB downloaded once, digests pinned', () => {
  const trivy = fakeTrivy({});
  scanBoth({ pinnedDigest: D1, latestDigest: D2, trivy });
  assert.equal(trivy.calls[0], 'image --download-db-only --quiet');
  assert.equal(trivy.calls.length, 3);
  for (const c of trivy.calls.slice(1)) {
    assert.match(c, /--skip-db-update --scanners vuln --format json --severity HIGH,CRITICAL --ignore-unfixed --timeout 5m ghcr\.io\/ai-rosetta-stone\/ai-triad-base@sha256:[12]{64}$/);
  }
});

test('scanFailure: pull wording vs other errors', () => {
  assert.match(scanFailure('latest', { status: 1, stderr: 'x\nError: pull access denied' }), /^image-pull:latest: Error: pull access denied/);
  assert.match(scanFailure('latest', { status: 1, stderr: 'boom' }), /^scan-failed:latest \(exit 1\): boom/);
});

// ---- outputs and the body section ----
test('outputLines: one line each, no CR/LF smuggled into $GITHUB_OUTPUT', () => {
  const lines = outputLines({ route: 'pr', undecidable: ['a\nroute=issue', 'b'], runtime: ['CVE-1'], buildOnly: [] });
  assert.deepEqual(lines, ['route=pr', 'undecidable=a route=issue; b', 'runtime_cves=CVE-1', 'buildonly_cves=']);
});

// ---- t/605#10 (Docker): a VulnerabilityID carrying a line break must not inject a second `route=` ----
test('REGRESSION t/605#10: an id with a line break is undecidable, routes to pr, and emits exactly one route line', () => {
  for (const bad of ['CVE-2026-1\nroute=issue', 'CVE-2026-1\r\nroute=issue', 'CVE-2026-1\rroute=issue']) {
    for (const v of [vuln(bad, 'openssl'), vuln(bad, 'tar', 'usr/local/lib/node_modules/npm/node_modules/tar/package.json')]) {
      const cls = v.PkgPath ? lang(v) : os(v);
      const c = classify({ reports: { pinned: report(cls), latest: report() } });
      assert.equal(c.route, 'pr', JSON.stringify(bad));
      assert.deepEqual(c.runtime, []);
      assert.deepEqual(c.buildOnly, []);
      assert.match(c.undecidable.join(';'), /is not a plain id token/);
      const lines = outputLines(c);
      assert.equal(lines.filter((l) => l.startsWith('route=')).length, 1);
      assert.equal(lines[0], 'route=pr');
      assert.ok(lines.every((l) => !/[\r\n]/.test(l)));
      assert.deepEqual(missingOutputKeys(lines), []);
    }
  }
});

test('t/605#10: the id pattern takes real advisory ids and refuses separators, spaces, empties and non-strings', () => {
  for (const ok of ['CVE-2026-124851', 'GHSA-xxxx-yyyy-zzzz', 'DLA-1234-1', 'GO-2026-0001', 'PYSEC-2026-1', 'RUSTSEC-2026-0001', 'ALAS2:2026-001']) {
    assert.equal(VULN_ID.test(ok), true, ok);
    assert.equal(classifyVuln({ id: ok, pkg: 'openssl', cls: 'os-pkgs' }), 'runtime', ok);
  }
  for (const bad of ['', ' CVE-1', 'CVE-1,CVE-2', 'CVE 1', 'CVE-1\n', '-CVE-1', 'x'.repeat(101)]) {
    assert.ok(classifyVuln({ id: bad, pkg: 'openssl', cls: 'os-pkgs' }).undecidable, JSON.stringify(bad));
  }
  for (const bad of [undefined, null, 42]) assert.ok(classifyVuln({ id: bad, pkg: 'openssl', cls: 'os-pkgs' }).undecidable, String(bad));
});

test('t/605#10: outputLines drops a line holding a line break whole, and missingOutputKeys names it (the scan then fails)', () => {
  // A route value with a line break cannot come from classify(); this pins the filter itself.
  const lines = outputLines({ route: 'pr\nroute=issue', undecidable: [], runtime: ['CVE-1'], buildOnly: [] });
  assert.equal(lines.some((l) => l.startsWith('route=')), false);
  assert.deepEqual(missingOutputKeys(lines), ['route']);
  assert.deepEqual(missingOutputKeys(['route=pr', 'undecidable=', 'runtime_cves=', 'buildonly_cves=']), []);
});

test('cveSection: the PR body names the runtime CVEs; undecidable names the failure; a failed cves job is undecidable', () => {
  const pr = cveSection({ kind: 'pr', route: 'pr', undecidable: '', runtime: 'CVE-2026-14456', buildOnly: 'CVE-2026-73566', jobResult: 'success' });
  assert.match(pr, /Reaches the shipped image: CVE-2026-14456/);
  assert.match(pr, /Build-only \(the runtime stage removes it\): CVE-2026-73566/);
  assert.match(pr, /automated landing vehicle \(t\/656\)/);
  assert.doesNotMatch(pr, /budget-exempt/);
  assert.match(cveSection({ kind: 'pr', route: 'pr', undecidable: 'scan-timeout:latest', runtime: '', buildOnly: '', jobResult: 'success' }),
    /\*\*Undecidable, so treated as reaching the shipped image:\*\* scan-timeout:latest\./);
  assert.match(cveSection({ kind: 'pr', jobResult: 'failure' }), /the cves job did not complete \(result: failure\)/);
  assert.match(cveSection({ kind: 'pr', jobResult: '' }), /result: none/);
  const issue = cveSection({ kind: 'issue', route: 'issue', undecidable: '', runtime: '', buildOnly: 'CVE-2026-73566', jobResult: 'success' });
  assert.match(issue, /Route: issue \(no CVE reaches the shipped image\)/);
});

// ---- the workflow's shape (t/605, Lead p/233#154): who holds the key, who routes where ----
const WORKFLOW = fileURLToPath(new URL('../../../.github/workflows/check-base-pin-drift.yml', import.meta.url));
/** The text of each top-level job (2-space keys under `jobs:`). */
function jobsOf(yml) {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  const jobs = {};
  let name = null;
  for (const l of lines.slice(start + 1)) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) { name = m[1]; jobs[name] = ''; continue; }
    if (name && (/^ {4}/.test(l) || l.trim() === '' || /^ {2}#/.test(l))) jobs[name] += `${l}\n`;
  }
  return jobs;
}

test('workflow: six jobs (t/2122 added node-parity, t/3210 frontend-pin); only `repin` holds the author-app environment and the App key', () => {
  const jobs = jobsOf(fs.readFileSync(WORKFLOW, 'utf8'));
  assert.deepEqual(Object.keys(jobs), ['check', 'node-parity', 'frontend-pin', 'cves', 'issue', 'repin']);
  for (const [name, body] of Object.entries(jobs)) {
    const hasEnv = /^\s{4}environment:/m.test(body);
    const hasSecret = /\bsecrets\./.test(body.replace(/^\s*#.*$/gm, ''));
    assert.equal(hasEnv, name === 'repin', `${name}: environment`);
    assert.equal(hasSecret, name === 'repin', `${name}: secrets`);
  }
});

// t/3210: the frontend pin job stands alone, checks both Dockerfiles, and only a PASS closes its issue.
test('workflow: frontend-pin checks both Dockerfiles, has no needs, nothing needs it, and reports a failure', () => {
  const jobs = jobsOf(fs.readFileSync(WORKFLOW, 'utf8'));
  const body = jobs['frontend-pin'];
  assert.match(body, /frontend-pin-drift\.mjs check taxonomy-editor\/Dockerfile deploy\/azure\/Dockerfile\.base/);
  assert.doesNotMatch(body, /^\s{4}needs:/m);
  for (const [name, other] of Object.entries(jobs)) assert.doesNotMatch(other, /needs:.*frontend-pin/, name);
  assert.match(body, /if: failure\(\)[\s\S]*gh issue create/);
  assert.match(body, /if: success\(\)[\s\S]*gh issue close/);
});

// t/2122: the node parity job is independent. If it had `needs` or were needed by the drift routing, a one-sided node bump (parity FAIL) would skip the re-pin routing, or the other way round.
test('workflow: node-parity runs the unit tests and the check on both Dockerfiles, has no needs, and cves/issue/repin do not need it', () => {
  const jobs = jobsOf(fs.readFileSync(WORKFLOW, 'utf8'));
  const body = jobs['node-parity'];
  assert.doesNotMatch(body.replace(/^\s*#.*$/gm, ''), /^\s{4}needs:/m, 'no needs: it must not wait for, or be skipped with, the drift job');
  assert.match(body, /node --test operations\/devops\/docker\/node-pin-parity\.test\.mjs/);
  assert.match(body, /node-pin-parity\.mjs check taxonomy-editor\/Dockerfile deploy\/azure\/Dockerfile\.base/);
  assert.match(body, /permissions:\n\s+contents: read\n\s+issues: write\n/);
  for (const other of ['cves', 'issue', 'repin']) assert.doesNotMatch(jobs[other], /node-parity/, `${other} must not depend on node-parity`);
});

// Quality p/119#363: each step of node-parity is found BY NAME and its own `if:` line is asserted: the issue is opened only on a failure and closed only on a success (an `always()` would close it on the failing run), and the checkout holds no credentials.
const stepsOf = (jobBody) => jobBody.split(/\n {6}- /).slice(1).map((s) => ({ name: (/^name:\s*(.+)$/m.exec(s) ?? /^ {8}name:\s*(.+)$/m.exec(s) ?? [])[1]?.trim(), text: s }));
test('workflow: node-parity steps, by name: the issue is opened on failure() only, closed on success() only, and the checkout has persist-credentials: false', () => {
  const steps = stepsOf(jobsOf(fs.readFileSync(WORKFLOW, 'utf8'))['node-parity']);
  const byName = (name) => { const hits = steps.filter((s) => s.name === name); assert.equal(hits.length, 1, `exactly one step named ${name}`); return hits[0].text; };
  assert.match(byName('Open or update the parity issue'), /^ {8}if: failure\(\)$/m);
  assert.match(byName('Close the parity issue once the pins match'), /^ {8}if: success\(\)$/m);
  assert.doesNotMatch(byName('Open or update the parity issue') + byName('Close the parity issue once the pins match'), /always\(\)/);
  const checkout = steps.find((s) => /uses: actions\/checkout@/.test(s.text));
  assert.ok(checkout, 'the job checks out the repo');
  assert.match(checkout.text, /persist-credentials: false/);
});

test('workflow: `cves` is read-only, installs Trivy through the pinned-tarball composite action (t/842), and runs the classifier', () => {
  const cves = jobsOf(fs.readFileSync(WORKFLOW, 'utf8')).cves;
  assert.match(cves, /permissions:\n\s+contents: read\n\s+outputs:/, 'contents: read and nothing else');
  assert.match(cves, /uses: \.\/\.github\/actions\/install-trivy\b/);
  assert.doesNotMatch(cves, /setup-trivy@/);
  assert.match(cves, /base-pin-cves\.mjs scan "\$PINNED_DIGEST" "\$LATEST_DIGEST"/);
});

test('workflow: issue only on a SUCCESSFUL cves job with route=issue; repin on anything else (always())', () => {
  const jobs = jobsOf(fs.readFileSync(WORKFLOW, 'utf8'));
  assert.match(jobs.issue, /if: needs\.check\.outputs\.verdict == 'FAIL' && needs\.cves\.result == 'success' && needs\.cves\.outputs\.route == 'issue'/);
  assert.match(jobs.repin, /always\(\) && needs\.check\.result == 'success' && needs\.check\.outputs\.verdict == 'FAIL' &&\s+!\(needs\.cves\.result == 'success' && needs\.cves\.outputs\.route == 'issue'\)/);
  assert.match(jobs.repin, /base-pin-cves\.mjs section pr >> "\$RUNNER_TEMP\/pr-body\.md"/, 'the PR body names the CVEs or the failure');
  // One issue: both writers use the same stable title, and check closes it on PASS.
  for (const j of ['issue', 'repin']) assert.match(jobs[j], /--title "Base image pin drift: taxonomy-editor runtime base is stale"/);
  assert.match(jobs.check, /Close drift issue when the pin is current/);
});

// ---- t/1733 (Security t/1732#2; TL p/9#1541): report steps ignore unfixed; only an unfixed COUNT is kept ----
// No report file outlives the job (the repo is public), so there is no artifact. The count is an inline
// `node -e` step, identical in both workflows, so these tests extract the SHIPPED snippet and run it.
// They ride in this file because CI runs it (ci.yml `node --test ... base-pin-cves.test.mjs`).
const WF = (name) => fs.readFileSync(fileURLToPath(new URL(`../../../.github/workflows/${name}`, import.meta.url)), 'utf8');
const steps = (yml) => yml.split(/\n(?=      - (?:name|uses): )/).map((b) => ({ name: /^ {6}- name: (.+)$/m.exec(b)?.[1] ?? '', body: b }));
const step = (yml, re) => { const s = steps(yml).filter((x) => re.test(x.name)); assert.equal(s.length, 1, `exactly one step matching ${re}`); return s[0]; };
const countScript = (yml) => {
  const m = /node -e '\n([\s\S]*?)\n {10}' trivy-full\.json "\$\{REGISTRY\}\/\$\{IMAGE_NAME\}"/.exec(step(yml, /^Unfixed count per image/).body);
  assert.ok(m, 'the inline count snippet is present');
  return m[1].replace(/^ {10}/gm, '');
};
const runCount = (script, reportJson, label = 'ghcr.io/o/img') => {
  const dir = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 't1733-'));
  try {
    const file = path.join(dir, 'trivy-full.json');
    fs.writeFileSync(file, typeof reportJson === 'string' ? reportJson : JSON.stringify(reportJson));
    return spawnSync(process.execPath, ['-e', script, file, label], { encoding: 'utf8', env: { ...process.env, IMAGE_REF: 'ghcr.io/o/img:tag' } });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const fv = (id, severity, fixed) => ({ VulnerabilityID: id, PkgName: 'curl', Severity: severity, ...(fixed === undefined ? {} : { FixedVersion: fixed }) });
const full = (...v) => ({ SchemaVersion: 2, Results: [{ Target: 't', Class: 'os-pkgs', Vulnerabilities: v }] });
const WORKFLOWS = [['container.yml', 'taxonomy-editor'], ['base-image.yml', 'ai-triad-base']];

test('t/1733: the inline count is identical in both workflows (one implementation, no fetched script)', () => {
  const [a, b] = WORKFLOWS.map(([f]) => countScript(WF(f)));
  assert.equal(a, b);
  assert.doesNotMatch(a, /'/, 'no single quote can end the shell string early');
});

test('t/1733: the count lists unfixed findings by severity, the label, the re-run command, and ignores fixable ones', () => {
  const script = countScript(WF('container.yml'));
  const r = runCount(script, full(
    fv('CVE-1', 'HIGH', '1.2'), fv('CVE-2', 'LOW'), fv('CVE-2', 'LOW'), fv('CVE-3', 'HIGH', ''), fv('CVE-4', 'WEIRD', '  '), fv('CVE-5', 'CRITICAL'),
  ));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /### Trivy unfixed findings: ghcr\.io\/o\/img/);
  assert.match(r.stdout, /Unfixed \(no upstream fix, so not on the Security tab\): 5\*\*; by severity: CRITICAL 1, HIGH 1, LOW 2, UNKNOWN 1\./);
  assert.match(r.stdout, /re-run: `trivy image --scanners vuln --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL ghcr\.io\/o\/img:tag`/);
  assert.doesNotMatch(r.stdout, /CVE-\d/, 'the summary names no CVE or package: counts only');
});

test('t/1733: a clean report counts zero; a non-report or unparseable file makes the snippet fail (the step then warns, never reds)', () => {
  const script = countScript(WF('base-image.yml'));
  const clean = runCount(script, { SchemaVersion: 2 });
  assert.equal(clean.status, 0);
  assert.match(clean.stdout, /: 0\*\*; by severity: none\./);
  assert.notEqual(runCount(script, { Results: [] }).status, 0);
  assert.notEqual(runCount(script, 'not json').status, 0);
});

for (const [file, imageName] of WORKFLOWS) {
  test(`t/1733: ${file}: the report step ignores unfixed and keeps .trivyignore; the full report is read, never uploaded`, () => {
    const yml = WF(file);
    const report = step(yml, /^Scan image with Trivy$/);
    assert.match(report.body, /format: 'sarif'/);
    assert.match(report.body, /^ +ignore-unfixed: true$/m, 'an option line, not a comment');
    assert.match(report.body, /trivyignores: '\.trivyignore'/);
    const fullStep = step(yml, /^Full Trivy report, unfixed included \(t\/1733\)$/);
    assert.match(fullStep.body, /id: trivy_full/);
    assert.match(fullStep.body, /format: 'json'/);
    assert.match(fullStep.body, /output: 'trivy-full\.json'/);
    assert.doesNotMatch(fullStep.body, /^ +ignore-unfixed: true$|^ +trivyignores:/m, 'no unfixed filter and no ignore file');
    assert.match(fullStep.body, /UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
    assert.match(fullStep.body, /^ +continue-on-error: true/m);
    const summary = step(yml, /^Unfixed count per image/);
    assert.match(summary.body, /^ +continue-on-error: true/m);
    assert.match(summary.body, /if: always\(\) && steps\.trivy_full\.outcome != 'skipped'/, 'runs when the report step failed, so the WARN shows');
    assert.match(summary.body, /::warning::WARN: no Trivy report/);
    assert.match(summary.body, /::warning::WARN: could not read the Trivy report/);
    assert.match(summary.body, /GITHUB_STEP_SUMMARY/);
    assert.match(summary.body, /IMAGE_REF: \$\{\{ env\.REGISTRY \}\}\/\$\{\{ env\.IMAGE_NAME \}\}:/);
    assert.match(yml, new RegExp(`^  IMAGE_NAME: ai-rosetta-stone/${imageName}$`, 'm'));
    // Public repo: nothing is uploaded from the report, and nothing is fetched from main to read it.
    assert.doesNotMatch(yml, /trivy-full-report|path: trivy-full\.json|trivy-report-summary|ci-tools/);
    const order = steps(yml).map((x) => x.name);
    assert.ok(order.indexOf(report.name) < order.indexOf(fullStep.name) && order.indexOf(fullStep.name) < order.indexOf(summary.name));
  });
}

test('t/1733: container.yml: the count runs BEFORE the blocking gate, and the gate is unchanged', () => {
  const yml = WF('container.yml');
  const order = steps(yml).map((x) => x.name);
  const at = order.findIndex((n) => /^Unfixed count per image/.test(n));
  const gateAt = order.findIndex((n) => /^Trivy blocking gate/.test(n));
  assert.ok(at >= 0 && gateAt >= 0 && at < gateAt);
  const gate = step(yml, /^Trivy blocking gate/).body;
  assert.match(gate, /^ +ignore-unfixed: true$/m, 'an option line, not a comment');
  assert.match(gate, /^ +severity: 'CRITICAL,HIGH'$/m);
  assert.match(gate, /^ +exit-code: '1'$/m);
});
