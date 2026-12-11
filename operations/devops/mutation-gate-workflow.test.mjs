// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1929: pins the TL's gate conditions (t/1928#3) and the security shape of .github/workflows/mutation-gate.yml. Text-level on purpose (no YAML library in the repo's node tests);
// check-workflow-yaml.py and actionlint (CI) check that the file parses and is well formed. Each pin has a mutant arm: the same rule applied to a doctored copy must FAIL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const WF = read('.github/workflows/mutation-gate.yml');

/** The text of one top-level job (from `  name:` to the next 2-space job key), without comments. */
const stripComments = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
function jobText(wf, name) {
  const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][\\w-]*:\\n|\\s*$(?![\\s\\S]))`, 'm').exec(wf);
  assert.ok(m, `job ${name} not found`); return stripComments(m[1]);
}
const head = (wf) => stripComments(wf.slice(0, wf.indexOf('\njobs:\n')));

// ---- the rules, as functions of the workflow text, so the mutant arms can run them on doctored copies ----
const rules = {
  triggersOnly: (wf) => { const h = head(wf); return /^on:\n  pull_request:\n    types: \[labeled, synchronize\]\n  workflow_dispatch:/m.test(h) && !/pull_request_target/.test(stripComments(wf)) && (h.match(/^  [a-z_]+:/gm) ?? []).filter((k) => /^  (push|schedule|workflow_run|issue_comment|pull_request_review|release|repository_dispatch|check_run|check_suite)/.test(k)).length === 0; },
  workflowReadOnly: (wf) => { const h = head(wf); return /^permissions:\n  contents: read\n(?!  )/m.test(h) && !/^permissions:\n(  .*\n)*  (checks|pull-requests|actions|issues|statuses|id-token|packages|deployments|security-events): /m.test(h); },
  checksWriteOnlyInReportJob: (wf) => { const body = stripComments(wf); const all = body.match(/checks: write/g) ?? []; return all.length === 1 && /checks: write/.test(jobText(wf, 'report')); },
  persistFalseEverywhere: (wf) => { const t = stripComments(wf); const co = t.split('uses: actions/checkout@').slice(1); return co.length >= 2 && co.every((c) => /persist-credentials: false/.test(c.split(/\n\s{6}- /)[0])); },
  timeouts: (wf) => ['resolve', 'mutate', 'report'].every((j) => /^    timeout-minutes: \d+$/m.test(jobText(wf, j))) && Number(/^    timeout-minutes: (\d+)$/m.exec(jobText(wf, 'mutate'))[1]) <= 45,
  concurrency: (wf) => /^concurrency:\n  group: mutation-\$\{\{ github\.event\.pull_request\.number \|\| inputs\.pr \}\}\n  cancel-in-progress: true$/m.test(head(wf)),
  labelAndSameRepoGate: (wf) => { const j = jobText(wf, 'resolve'); return /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/.test(j) && /github\.event\.label\.name == 'mutation'/.test(j) && /contains\(github\.event\.pull_request\.labels\.\*\.name, 'mutation'\)/.test(j) && /github\.event_name == 'workflow_dispatch'/.test(j); },
  noSecrets: (wf) => !/secrets\./.test(stripComments(wf)) && !/\$\{\{ *secrets/.test(stripComments(wf)),
  mutateReadOnly: (wf) => { const j = jobText(wf, 'mutate'); return /permissions:\n      contents: read\n(?!      )/.test(j) && !/(checks|pull-requests|actions|id-token): write/.test(j); },
  reportRunsTheBase: (wf) => { const j = jobText(wf, 'report'); return /ref: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.sha \}\}/.test(j) && /node operations\/devops\/mutation-gate-report\.mjs/.test(j) && !/head_sha \}\}\n\s+persist/.test(j.split('actions/checkout')[1] ?? ''); },
  mutateChecksOutTheHeadSha: (wf) => /ref: \$\{\{ needs\.resolve\.outputs\.head_sha \}\}/.test(jobText(wf, 'mutate').split('uses: pnpm')[0]),
  stableNames: (wf) => /^name: mutation-gate$/m.test(wf) && /^    name: report$/m.test(jobText(wf, 'report') ? wf : '') && !/^    name: mutation-gate$/m.test(wf),
  toolingGuard: (wf) => { const r = jobText(wf, 'resolve'); return /grep -Eq '\^\(operations\/devops\/refactorer\/\|\\.github\/workflows\/mutation-gate\\.yml\$\|operations\/devops\/mutation-gate-\)'/.test(r) && /tooling_changed: \$\{\{ steps\.pr\.outputs\.tooling_changed \}\}/.test(r) && /echo "tooling_changed=\$tooling"/.test(r) && /^    if: needs\.resolve\.outputs\.tooling_changed == 'false'$/m.test(jobText(wf, 'mutate')) && /TOOLING_CHANGED: \$\{\{ needs\.resolve\.outputs\.tooling_changed \}\}/.test(jobText(wf, 'report')); },
  mutateHasNoCache: (wf) => !/\bcache(-dependency-path)?:/.test(jobText(wf, 'mutate')) && !/actions\/cache/.test(jobText(wf, 'mutate')),
  tracksRenames: (wf) => /--jq '\.\[\] \| \.filename, \(\.previous_filename \/\/ empty\)'/.test(jobText(wf, 'resolve')),
  packetNoLeadingDash: (wf) => /\^\[A-Za-z0-9\._\]\[A-Za-z0-9\._\/-\]\*\\\.json\$/.test(jobText(wf, 'resolve')),
  // Quality p/262#169: the mutate job installs the PR's OWN lockfile: the install must be frozen (a changed lockfile fails instead of being rewritten and trusted)
  frozenInstall: (wf) => { const j = jobText(wf, 'mutate'); return /pnpm install --frozen-lockfile --filter taxonomy-editor/.test(j) && !/pnpm install(?! --frozen-lockfile)/.test(j); },
  // ... and on the workflow_dispatch path these two shell guards are the ONLY fork and closed-PR guards (the `if:` covers only the pull_request path)
  dispatchGuards: (wf) => { const j = jobText(wf, 'resolve'); return /if \[ "\$head_repo" != "\$REPO" \]; then echo "::error::[^\n]*; exit 1; fi/.test(j) && /if \[ "\$state" != "open" \]; then echo "::error::[^\n]*; exit 1; fi/.test(j) && /gh api "repos\/\$REPO\/pulls\/\$PR_INPUT" --jq '\{sha: \.head\.sha, repo: \.head\.repo\.full_name, state: \.state\}'/.test(j); },
  actionsPinnedToShas: (wf) => (stripComments(wf).match(/^\s*(?:- )?uses: \S+/gm) ?? []).every((u) => /@[0-9a-f]{40}\s*$/.test(u)),
};

test('the real workflow satisfies every gate condition (TL t/1928#3 + the Lead\'s two) and the security shape', () => {
  for (const [name, rule] of Object.entries(rules)) assert.equal(rule(WF), true, `rule ${name} fails on mutation-gate.yml`);
});

const mut = (a, b) => { assert.ok(WF.includes(a), `mutant anchor missing: ${a.slice(0, 50)}`); return WF.replace(a, b); };
test('FAILING ARMS: each rule rejects a doctored copy', () => {
  const arms = [
    ['triggersOnly', mut('  pull_request:\n    types: [labeled, synchronize]', '  pull_request_target:\n    types: [labeled, synchronize]')],
    ['triggersOnly', mut('types: [labeled, synchronize]', 'types: [labeled, synchronize, opened]')],
    ['triggersOnly', mut('  workflow_dispatch:\n    inputs:', '  push:\n  workflow_dispatch:\n    inputs:')],
    ['workflowReadOnly', mut('permissions:\n  contents: read\n\nconcurrency', 'permissions:\n  contents: read\n  checks: write\n\nconcurrency')],
    ['workflowReadOnly', mut('permissions:\n  contents: read\n\nconcurrency', 'permissions:\n  contents: write\n\nconcurrency')],
    ['checksWriteOnlyInReportJob', mut('    permissions:\n      contents: read\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v6\n        with:\n          ref: ${{ needs.resolve.outputs.head_sha }}', '    permissions:\n      contents: read\n      checks: write\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v6\n        with:\n          ref: ${{ needs.resolve.outputs.head_sha }}')],
    ['persistFalseEverywhere', mut('          ref: ${{ needs.resolve.outputs.head_sha }}\n          persist-credentials: false', '          ref: ${{ needs.resolve.outputs.head_sha }}')],
    ['timeouts', mut('    timeout-minutes: 45', '    timeout-minutes: 360')],
    ['timeouts', mut('    runs-on: ubuntu-latest\n    timeout-minutes: 10\n    permissions:\n      contents: read\n      checks: write', '    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n      checks: write')],
    ['concurrency', mut('  cancel-in-progress: true', '  cancel-in-progress: false')],
    ['concurrency', mut('group: mutation-${{', 'group: mutation-all-${{')],
    ['labelAndSameRepoGate', mut("github.event.label.name == 'mutation'", "github.event.label.name != ''")],
    ['labelAndSameRepoGate', mut('github.event.pull_request.head.repo.full_name == github.repository &&', '')],
    ['noSecrets', mut('GH_TOKEN: ${{ github.token }}\n          REPO: ${{ github.repository }}\n          PR_INPUT', 'GH_TOKEN: ${{ secrets.PAT }}\n          REPO: ${{ github.repository }}\n          PR_INPUT')],
    ['mutateReadOnly', mut('    timeout-minutes: 45\n    permissions:\n      contents: read', '    timeout-minutes: 45\n    permissions:\n      contents: read\n      id-token: write')],
    ['reportRunsTheBase', mut('ref: ${{ github.event.pull_request.base.sha || github.sha }}', 'ref: ${{ needs.resolve.outputs.head_sha }}')],
    ['mutateChecksOutTheHeadSha', mut('ref: ${{ needs.resolve.outputs.head_sha }}\n          persist-credentials: false\n\n      - uses: pnpm', 'ref: ${{ github.sha }}\n          persist-credentials: false\n\n      - uses: pnpm')],
    ['stableNames', mut('    name: report', '    name: mutation-gate')],
    ['stableNames', mut('name: mutation-gate\n\n# t/1929', 'name: mutation gate\n\n# t/1929')],
    ['toolingGuard', mut("    if: needs.resolve.outputs.tooling_changed == 'false'\n", '')],
    ['toolingGuard', mut("tooling_changed == 'false'", "tooling_changed != 'true'")],
    ['toolingGuard', mut('          TOOLING_CHANGED: ${{ needs.resolve.outputs.tooling_changed }}\n', '')],
    ['toolingGuard', mut('operations/devops/mutation-gate-)', 'operations/devops/mutation-gate-x)')],
    ['toolingGuard', mut('operations/devops/refactorer/|', 'operations/devops/refactorer-x/|')],
    ['mutateHasNoCache', mut("          node-version: '26'\n\n      - name: Install dependencies", "          node-version: '26'\n          cache: 'pnpm'\n\n      - name: Install dependencies")],
    ['tracksRenames', mut(".[] | .filename, (.previous_filename // empty)", '.[].filename')],
    ['packetNoLeadingDash', mut('^[A-Za-z0-9._][A-Za-z0-9._/-]*', '^[A-Za-z0-9._/-]+')],
    ['frozenInstall', mut('pnpm install --frozen-lockfile --filter taxonomy-editor', 'pnpm install --filter taxonomy-editor')],
    ['dispatchGuards', mut('if [ "$head_repo" != "$REPO" ]; then', 'if false; then')],
    ['dispatchGuards', mut('if [ "$state" != "open" ]; then', 'if false; then')],
    ['dispatchGuards', mut('repo: .head.repo.full_name', 'repo: .base.repo.full_name')],
    ['actionsPinnedToShas', mut('actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1  # v6', 'actions/setup-node@v6')],
  ];
  for (const [rule, doctored] of arms) assert.equal(rules[rule](doctored), false, `rule ${rule} did not reject its doctored copy`);
});

test('required-contexts.json is untouched: mutation-gate is advisory, not a required context', () => {
  const rc = read('.github/ci/required-contexts.json');
  assert.doesNotMatch(rc, /mutation-gate/);
});

test('the report job posts the stable check name and the helper files the workflow runs exist', () => {
  const r = read('operations/devops/mutation-gate-report.mjs');
  assert.match(r, /export const CHECK_NAME = 'mutation-gate'/);
  for (const f of ['operations/devops/mutation-gate-report.mjs', 'operations/devops/mutation-gate-verdict.mjs', 'operations/devops/refactorer/verify.mjs']) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
});

test('the gate step never fails the job on the gate\'s own exit: the exit code is DATA for the report job (a red mutate job would hide a crash behind no check at all)', () => {
  const j = jobText(WF, 'mutate');
  assert.match(j, /echo \$\? > "\$raw\/verify\.exit"/); assert.match(j, /\n          exit 0\n/);
  assert.match(j, /timeout 38m node operations\/devops\/refactorer\/verify\.mjs "\$PACKET" --mutation/);
  assert.match(jobText(WF, 'report'), /if: always\(\) && needs\.resolve\.result == 'success'/);
});

test('the packet path is validated before use: plain repo-relative .json, no .., not absolute; the packet is the ONE *.mutation-packet.json of the PR or the dispatch input', () => {
  const j = jobText(WF, 'resolve');
  assert.match(j, /\^\[A-Za-z0-9\._\]\[A-Za-z0-9\._\/-\]\*\\\.json\$/); assert.match(j, /"\$packet" != \*\.\.\*/); assert.match(j, /"\$packet" != \/\*/);
  assert.match(j, /\\\.mutation-packet\\\.json\$/); assert.match(j, /\$\{#found\[@\]\}" -eq 1/);
});
