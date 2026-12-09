// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/605: route a base-pin drift to an issue or a PR by whether a fixed CVE reaches the shipped image.
// Fixtures: drift with no CVE (issue), an npm-only CVE (issue), a runtime-image CVE (pr), every failure
// (pr, undecidable, named), plus the strip-list drift pin against taxonomy-editor/Dockerfile.
// Run: node --test operations/devops/docker/base-pin-cves.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  classify, classifyVuln, cveSection, fixedVulns, missingOutputKeys, outputLines, parseRuntimeRemovals, scanBoth, scanFailure,
  STRIP_PACKAGES, STRIP_PATHS, VULN_ID,
} from './base-pin-cves.mjs';
import { summarizeTrivyReport, summaryMarkdown } from './trivy-report-summary.mjs';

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

test('workflow: four jobs; only `repin` holds the author-app environment and the App key', () => {
  const jobs = jobsOf(fs.readFileSync(WORKFLOW, 'utf8'));
  assert.deepEqual(Object.keys(jobs), ['check', 'cves', 'issue', 'repin']);
  for (const [name, body] of Object.entries(jobs)) {
    const hasEnv = /^\s{4}environment:/m.test(body);
    const hasSecret = /\bsecrets\./.test(body.replace(/^\s*#.*$/gm, ''));
    assert.equal(hasEnv, name === 'repin', `${name}: environment`);
    assert.equal(hasSecret, name === 'repin', `${name}: secrets`);
  }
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

// ---- t/1733 (Security, t/1732#2): report steps ignore unfixed; the full report is kept, not hidden ----
// These ride in this file because CI runs it (ci.yml `node --test ... base-pin-cves.test.mjs`).
const full = (...v) => ({ SchemaVersion: 2, Results: [{ Target: 't', Class: 'os-pkgs', Vulnerabilities: v }] });
const fv = (id, severity, fixed) => ({ VulnerabilityID: id, PkgName: 'curl', Severity: severity, ...(fixed === undefined ? {} : { FixedVersion: fixed }) });

test('t/1733: summarizeTrivyReport counts fixable and unfixed findings, and distinct CVEs, by the --ignore-unfixed test', () => {
  const s = summarizeTrivyReport(full(
    fv('CVE-1', 'HIGH', '1.2'), fv('CVE-2', 'LOW'), fv('CVE-2', 'LOW'), fv('CVE-3', 'HIGH', ''), fv('CVE-4', 'WEIRD', '  '),
  ));
  assert.equal(s.findings, 5);
  assert.equal(s.fixable, 1);
  assert.equal(s.unfixed, 4); // an absent, empty or blank FixedVersion is unfixed
  assert.deepEqual(s.distinctCves, { all: 4, fixable: 1, unfixed: 3 });
  assert.deepEqual(s.unfixedBySeverity, { CRITICAL: 0, HIGH: 1, MEDIUM: 0, LOW: 2, UNKNOWN: 1 });
});

test('t/1733: summarizeTrivyReport handles a clean report and refuses a non-report (the CLI then warns and exits 1)', () => {
  assert.equal(summarizeTrivyReport({ SchemaVersion: 2 }).findings, 0);
  assert.equal(summarizeTrivyReport({ SchemaVersion: 2, Results: [{ Target: 'x' }] }).unfixed, 0);
  for (const bad of [null, [], {}, { Results: [] }, { SchemaVersion: 2, Results: 'x' }]) assert.throws(() => summarizeTrivyReport(bad), /not a Trivy JSON report|not an array/);
});

test('t/1733: summaryMarkdown names the image, the unfixed count and the artifact', () => {
  const md = summaryMarkdown({ label: 'ghcr.io/o/img', summary: summarizeTrivyReport(full(fv('CVE-1', 'HIGH', '1.2'), fv('CVE-2', 'LOW'))) });
  assert.match(md, /### Trivy full report: ghcr\.io\/o\/img/);
  assert.match(md, /\*\*unfixed\*\* \(not on the Security tab\) \| 1 \| 1 \|/);
  assert.match(md, /Unfixed by severity: LOW 1\./);
  assert.match(md, /trivy-full-report-\*` artifact.*30 days/);
});

const WF = (name) => fs.readFileSync(fileURLToPath(new URL(`../../../.github/workflows/${name}`, import.meta.url)), 'utf8');
const steps = (yml) => yml.split(/\n(?=      - (?:name|uses): )/).map((b) => ({ name: /^ {6}- name: (.+)$/m.exec(b)?.[1] ?? '', body: b }));
const step = (yml, re) => { const s = steps(yml).filter((x) => re.test(x.name)); assert.equal(s.length, 1, `exactly one step matching ${re}`); return s[0]; };

for (const [file, imageName, artifact] of [['container.yml', 'taxonomy-editor', 'trivy-full-report-taxonomy-editor'], ['base-image.yml', 'ai-triad-base', 'trivy-full-report-ai-triad-base']]) {
  test(`t/1733: ${file}: the SARIF report step ignores unfixed; the full report, summary and 30-day artifact follow it`, () => {
    const yml = WF(file);
    const report = step(yml, /^Scan image with Trivy$/);
    assert.match(report.body, /format: 'sarif'/);
    assert.match(report.body, /^ +ignore-unfixed: true$/m, 'an option line, not a comment');
    assert.match(report.body, /trivyignores: '\.trivyignore'/, 'the report keeps .trivyignore');
    const fullStep = step(yml, /^Full Trivy report, unfixed included \(t\/1733\)$/);
    assert.match(fullStep.body, /format: 'json'/);
    assert.match(fullStep.body, /output: 'trivy-full\.json'/);
    assert.doesNotMatch(fullStep.body, /^ +ignore-unfixed: true$|^ +trivyignores:/m, 'the full report applies no unfixed filter and no ignore file');
    assert.match(fullStep.body, /UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
    assert.match(fullStep.body, /continue-on-error: true/, 'a reporting fault must not block the build');
    const summary = step(yml, /^Unfixed count per image \(job summary, t\/1733\)$/);
    assert.match(summary.body, /trivy-report-summary\.mjs trivy-full\.json/);
    assert.match(summary.body, /"\$\{REGISTRY\}\/\$\{IMAGE_NAME\}"/, 'labelled with the image it scanned');
    assert.match(yml, new RegExp(`^  IMAGE_NAME: ai-rosetta-stone/${imageName}$`, 'm'), 'and that is the image this workflow builds');
    assert.match(summary.body, /GITHUB_STEP_SUMMARY/);
    const upload = step(yml, /^Upload full Trivy report artifact \(t\/1733\)$/);
    assert.match(upload.body, new RegExp(`name: ${artifact}$`, 'm'));
    assert.match(upload.body, /retention-days: 30/);
    // Every new reporting step is non-blocking, the upload too (SO on #6481): a red upload would fail the job.
    for (const st of [fullStep, summary, upload]) assert.match(st.body, /^ +continue-on-error: true/m, `${st.name} is continue-on-error`);
    assert.match(upload.body, /path: trivy-full\.json/);
    const order = steps(yml).map((x) => x.name);
    assert.ok(order.indexOf(report.name) < order.indexOf(fullStep.name) && order.indexOf(fullStep.name) < order.indexOf(summary.name) && order.indexOf(summary.name) < order.indexOf(upload.name));
  });
}

test('t/1733: container.yml: the full report is written BEFORE the blocking gate, and the gate is unchanged', () => {
  const yml = WF('container.yml');
  const order = steps(yml).map((x) => x.name);
  const up = order.indexOf('Upload full Trivy report artifact (t/1733)');
  const gateAt = order.findIndex((n) => /^Trivy blocking gate/.test(n));
  assert.ok(up >= 0 && gateAt >= 0 && up < gateAt, 'the artifact exists even when the gate fails');
  // The job builds `inputs.sha` (maybe older than the workflow), so the script comes from main, not the tree.
  const fetch = step(yml, /^Fetch the report summary script from main \(t\/1733\)$/).body;
  assert.match(fetch, /uses: actions\/checkout@[0-9a-f]{40}/);
  assert.match(fetch, /ref: main/);
  assert.match(fetch, /path: ci-tools/);
  assert.match(fetch, /sparse-checkout: operations\/devops\/docker\/trivy-report-summary\.mjs/);
  assert.match(fetch, /persist-credentials: false/);
  assert.match(fetch, /^ +continue-on-error: true/m, 'the script fetch is non-blocking too');
  assert.match(step(yml, /^Unfixed count per image/).body, /node ci-tools\/operations\/devops\/docker\/trivy-report-summary\.mjs/);
  const gate = step(yml, /^Trivy blocking gate/).body;
  assert.match(gate, /^ +ignore-unfixed: true$/m, 'an option line, not a comment');
  assert.match(gate, /^ +severity: 'CRITICAL,HIGH'$/m);
  assert.match(gate, /^ +exit-code: '1'$/m);
});
