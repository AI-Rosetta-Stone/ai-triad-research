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

// t/2048: the concurrency group, pinned as TEXT and as BEHAVIOUR. The expression is evaluated here with GitHub's semantics for the pieces it uses (format(), &&, || returning the operand, == on strings, an empty
// string being falsy), so the tests say which runs share a group (the newer replaces the older) and which cannot cancel each other.
export const CONCURRENCY_EXPR = "github.event_name == 'workflow_dispatch' && format('mutation-{0}-{1}', inputs.pr, inputs.packet_path || 'default') || format('mutation-{0}-label', github.event.pull_request.number)";
const concurrencyGroupExpr = (wf) => { const m = /^concurrency:\n  group: \$\{\{ (.*) \}\}\n  cancel-in-progress: true$/m.exec(head(wf)); return m ? m[1] : null; };
const format = (f, ...a) => f.replace(/\{(\d+)\}/g, (_, i) => String(a[Number(i)] ?? ''));
const groupOf = (expr, { event, pr, packet }) => new Function('github', 'inputs', 'format', `return ${expr};`)(
  { event_name: event, event: { pull_request: event === 'pull_request' ? { number: pr } : undefined } }, event === 'workflow_dispatch' ? { pr: String(pr), packet_path: packet } : {}, format);

// ---- the rules, as functions of the workflow text, so the mutant arms can run them on doctored copies ----
const rules = {
  triggersOnly: (wf) => { const h = head(wf); return /^on:\n  pull_request:\n    types: \[labeled, synchronize\]\n  workflow_dispatch:/m.test(h) && !/pull_request_target/.test(stripComments(wf)) && (h.match(/^  [a-z_]+:/gm) ?? []).filter((k) => /^  (push|schedule|workflow_run|issue_comment|pull_request_review|release|repository_dispatch|check_run|check_suite)/.test(k)).length === 0; },
  workflowReadOnly: (wf) => { const h = head(wf); return /^permissions:\n  contents: read\n(?!  )/m.test(h) && !/^permissions:\n(  .*\n)*  (checks|pull-requests|actions|issues|statuses|id-token|packages|deployments|security-events): /m.test(h); },
  checksWriteOnlyInReportJob: (wf) => { const body = stripComments(wf); const all = body.match(/checks: write/g) ?? []; return all.length === 1 && /checks: write/.test(jobText(wf, 'report')); },
  persistFalseEverywhere: (wf) => { const t = stripComments(wf); const co = t.split('uses: actions/checkout@').slice(1); return co.length >= 2 && co.every((c) => /persist-credentials: false/.test(c.split(/\n\s{6}- /)[0])); },
  timeouts: (wf) => ['resolve', 'mutate', 'report'].every((j) => /^    timeout-minutes: \d+$/m.test(jobText(wf, j))) && Number(/^    timeout-minutes: (\d+)$/m.exec(jobText(wf, 'mutate'))[1]) <= 45,
  concurrency: (wf) => concurrencyGroupExpr(wf) === CONCURRENCY_EXPR && /^concurrency:\n  group: .*\n  cancel-in-progress: true$/m.test(head(wf)),
  labelAndSameRepoGate: (wf) => { const j = jobText(wf, 'resolve'); return /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/.test(j) && /github\.event\.label\.name == 'mutation'/.test(j) && /contains\(github\.event\.pull_request\.labels\.\*\.name, 'mutation'\)/.test(j) && /github\.event_name == 'workflow_dispatch'/.test(j); },
  noSecrets: (wf) => !/secrets\./.test(stripComments(wf)) && !/\$\{\{ *secrets/.test(stripComments(wf)),
  mutateReadOnly: (wf) => { const j = jobText(wf, 'mutate'); return /permissions:\n      contents: read\n(?!      )/.test(j) && !/(checks|pull-requests|actions|id-token): write/.test(j); },
  // t/2050 (TL p/9#1681): the report job runs the DEFAULT BRANCH's current tip (never the PR head, never the PR's recorded base), logs the resolved sha, and posts a NEUTRAL check when the helper is missing.
  reportRunsTheBase: (wf) => { const j = jobText(wf, 'report'); const co = j.split('actions/checkout')[1] ?? ''; return /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/.test(co.split('\n      - ')[0]) && !/base\.sha|head_sha/.test(co.split('\n      - ')[0]) && /node operations\/devops\/mutation-gate-report\.mjs/.test(j); },
  reportLogsShaAndGuardsHelper: (wf) => { const j = jobText(wf, 'report'); return /id: helper/.test(j) && /git rev-parse HEAD/.test(j) && /\[ -f operations\/devops\/mutation-gate-report\.mjs \] && \[ -f operations\/devops\/mutation-gate-verdict\.mjs \]/.test(j) && /if: steps\.helper\.outputs\.present == 'false'/.test(j) && /if: steps\.helper\.outputs\.present == 'true'/.test(j) && /conclusion: "neutral"/.test(j) && /branch predates the gate/.test(j); },
  reportNamesPerPacket: (wf) => { const j = jobText(wf, 'report'); return (j.match(/EVENT_NAME: \$\{\{ github\.event_name \}\}/g) ?? []).length === 2 && (j.match(/PACKET: \$\{\{ needs\.resolve\.outputs\.packet \}\}/g) ?? []).length === 2 && /basename -- "\$p" \| tr -cd 'A-Za-z0-9\._-' \| cut -c1-100(?!\d)[\s\S]*\[ -n "\$base" \][\s\S]*mutation-gate \/ \$base/.test(j); },
  headerSaysTheCheckIsTheVerdict: (wf) => /THE CHECK, NOT THE RUN STATUS, IS THE VERDICT/.test(wf) && /exits 1 on a `failure` verdict, AFTER posting the check/.test(wf) && /`mutation-gate \/ <packet basename>`/.test(wf),
  mutateChecksOutTheHeadSha: (wf) => /ref: \$\{\{ needs\.resolve\.outputs\.head_sha \}\}/.test(jobText(wf, 'mutate').split('uses: pnpm')[0]),
  stableNames: (wf) => /^name: mutation-gate$/m.test(wf) && /^    name: report$/m.test(jobText(wf, 'report') ? wf : '') && !/^    name: mutation-gate$/m.test(wf),
  toolingGuard: (wf) => { const r = jobText(wf, 'resolve'); return /grep -Eq '\^\(operations\/devops\/refactorer\/\|\\.github\/workflows\/mutation-gate\\.yml\$\|operations\/devops\/mutation-gate-\)'/.test(r) && /tooling_changed: \$\{\{ steps\.pr\.outputs\.tooling_changed \}\}/.test(r) && /echo "tooling_changed=\$tooling"/.test(r) && /^    if: needs\.resolve\.outputs\.tooling_changed == 'false'$/m.test(jobText(wf, 'mutate')) && /TOOLING_CHANGED: \$\{\{ needs\.resolve\.outputs\.tooling_changed \}\}/.test(jobText(wf, 'report')); },
  mutateHasNoCache: (wf) => !/\bcache(-dependency-path)?:/.test(jobText(wf, 'mutate')) && !/actions\/cache/.test(jobText(wf, 'mutate')),
  tracksRenames: (wf) => /--jq '\.\[\] \| \.filename, \(\.previous_filename \/\/ empty\)'/.test(jobText(wf, 'resolve')),
  packetNoLeadingDash: (wf) => /\^\[A-Za-z0-9\._\]\[A-Za-z0-9\._\/-\]\*\\\.json\$/.test(jobText(wf, 'resolve')),
  // Quality p/262#169: the mutate job installs the PR's OWN lockfile: the install must be frozen (a changed lockfile fails instead of being rewritten and trusted)
  frozenInstall: (wf) => { const j = jobText(wf, 'mutate'); return /pnpm install --frozen-lockfile \$filters/.test(j) && !/pnpm install(?! --frozen-lockfile)/.test(j); },   // t/2267: the filters come from mutation-gate-install.mjs (pinned in its own test)
  // ... and on the workflow_dispatch path these two shell guards are the ONLY fork and closed-PR guards (the `if:` covers only the pull_request path)
  dispatchGuards: (wf) => { const j = jobText(wf, 'resolve'); return /if \[ "\$head_repo" != "\$REPO" \]; then echo "::error::[^\n]*; exit 1; fi/.test(j) && /if \[ "\$state" != "open" \]; then echo "::error::[^\n]*; exit 1; fi/.test(j) && /gh api "repos\/\$REPO\/pulls\/\$PR_INPUT" --jq '\{sha: \.head\.sha, repo: \.head\.repo\.full_name, state: \.state\}'/.test(j); },
  actionsPinnedToShas: (wf) => (stripComments(wf).match(/^\s*(?:- )?uses: \S+/gm) ?? []).every((u) => /@[0-9a-f]{40}\s*$/.test(u)),
};

test('the real workflow satisfies every gate condition (TL t/1928#3 + the Lead\'s two) and the security shape', () => {
  for (const [name, rule] of Object.entries(rules)) assert.equal(rule(WF), true, `rule ${name} fails on mutation-gate.yml`);
});

const mut = (a, b) => { assert.ok(WF.includes(a), `mutant anchor missing: ${a.slice(0, 50)}`); return WF.replace(a, b); };
// t/2121: a mutant anchor given as a PATTERN: a Dependabot bump moves the SHA after '@' (actions/setup-node@<40-hex>), so the anchor matches by shape, not by one SHA. It still fails when no
// such line exists (the file has two today: the mutate and the report job; the first is doctored).
const SETUP_NODE_PIN = /actions\/setup-node@[0-9a-f]{40}  # v6/;
const mutRe = (wf, re, b) => { assert.ok(re.test(wf), `mutant anchor missing: ${re}`); return wf.replace(re, b); };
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
    ['concurrency', mut("format('mutation-{0}-label', github.event.pull_request.number)", "format('mutation-{0}', github.event.pull_request.number)")],
    ['concurrency', mut("format('mutation-{0}-{1}', inputs.pr, inputs.packet_path || 'default')", "format('mutation-{0}', inputs.pr)")],
    ['concurrency', mut("github.event_name == 'workflow_dispatch' &&", "github.event_name != 'workflow_dispatch' &&")],
    ['labelAndSameRepoGate', mut("github.event.label.name == 'mutation'", "github.event.label.name != ''")],
    ['labelAndSameRepoGate', mut('github.event.pull_request.head.repo.full_name == github.repository &&', '')],
    ['noSecrets', mut('GH_TOKEN: ${{ github.token }}\n          REPO: ${{ github.repository }}\n          PR_INPUT', 'GH_TOKEN: ${{ secrets.PAT }}\n          REPO: ${{ github.repository }}\n          PR_INPUT')],
    ['mutateReadOnly', mut('    timeout-minutes: 45\n    permissions:\n      contents: read', '    timeout-minutes: 45\n    permissions:\n      contents: read\n      id-token: write')],
    ['reportRunsTheBase', mut('ref: ${{ github.event.repository.default_branch }}', 'ref: ${{ needs.resolve.outputs.head_sha }}')],
    ['reportRunsTheBase', mut('ref: ${{ github.event.repository.default_branch }}', 'ref: ${{ github.event.pull_request.base.sha || github.sha }}')],
    ['reportRunsTheBase', mut('ref: ${{ github.event.repository.default_branch }}', 'ref: main')],
    ['reportLogsShaAndGuardsHelper', mut('$(git rev-parse HEAD)', '$(date)')],
    ['reportLogsShaAndGuardsHelper', mut("if: steps.helper.outputs.present == 'false'", "if: steps.helper.outputs.present == 'never'")],
    ['reportLogsShaAndGuardsHelper', mut('conclusion: "neutral"', 'conclusion: "failure"')],
    ['reportLogsShaAndGuardsHelper', mut(' && [ -f operations/devops/mutation-gate-verdict.mjs ]', '')],
    ['reportLogsShaAndGuardsHelper', mut("if: steps.helper.outputs.present == 'true'", '')],
    ['reportNamesPerPacket', mut('          PACKET: ${{ needs.resolve.outputs.packet }}\n          TOOLING_CHANGED', '          TOOLING_CHANGED')],
    ['reportNamesPerPacket', mut('name="mutation-gate / $base"', 'name="mutation-gate"')],
    ['reportNamesPerPacket', mut("tr -cd 'A-Za-z0-9._-'", "tr -d ' '")],
    ['reportNamesPerPacket', mut('cut -c1-100', 'cut -c1-1000')],
    ['reportNamesPerPacket', mut('[ -n "$base" ]', '[ -n "$PACKET" ]')],
    ['reportNamesPerPacket', mut('basename -- "$p" | tr -cd', 'echo "$p" | tr -cd')],
    ['reportNamesPerPacket', mut('basename -- "$p"', 'basename "$p"')],
    ['headerSaysTheCheckIsTheVerdict', mut('THE CHECK, NOT THE RUN STATUS, IS THE VERDICT', 'THE RUN IS THE VERDICT')],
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
    ['frozenInstall', mut('pnpm install --frozen-lockfile $filters', 'pnpm install $filters')],
    ['dispatchGuards', mut('if [ "$head_repo" != "$REPO" ]; then', 'if false; then')],
    ['dispatchGuards', mut('if [ "$state" != "open" ]; then', 'if false; then')],
    ['dispatchGuards', mut('repo: .head.repo.full_name', 'repo: .base.repo.full_name')],
    ['actionsPinnedToShas', mutRe(WF, SETUP_NODE_PIN, 'actions/setup-node@v6')],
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

const G = (o) => groupOf(CONCURRENCY_EXPR, o);
test('t/2048: the concurrency group in the file IS the pinned expression, with cancel-in-progress', () => {
  assert.equal(concurrencyGroupExpr(WF), CONCURRENCY_EXPR);
  assert.match(head(WF), /^concurrency:\n  group: \$\{\{ .* \}\}\n  cancel-in-progress: true$/m);
});

test('t/2048: two dispatches for DIFFERENT packets of one PR get DIFFERENT groups (they cannot cancel each other); the SAME packet shares one (the newer replaces the older)', () => {
  const a = G({ event: 'workflow_dispatch', pr: 6755, packet: 'ops/a.mutation-packet.json' });
  const b = G({ event: 'workflow_dispatch', pr: 6755, packet: 'ops/b.mutation-packet.json' });
  const a2 = G({ event: 'workflow_dispatch', pr: 6755, packet: 'ops/a.mutation-packet.json' });
  assert.equal(a, 'mutation-6755-ops/a.mutation-packet.json');
  assert.notEqual(a, b); assert.equal(a, a2);
});

test('t/2048: a label/synchronize run has its OWN per-PR label group: a push replaces the old label run, never touches a dispatch group, and another PR never shares it', () => {
  const l1 = G({ event: 'pull_request', pr: 6768 }); const l2 = G({ event: 'pull_request', pr: 6768 });
  assert.equal(l1, 'mutation-6768-label'); assert.equal(l1, l2);
  assert.notEqual(l1, G({ event: 'workflow_dispatch', pr: 6768, packet: 'ops/a.mutation-packet.json' }));
  assert.notEqual(l1, G({ event: 'pull_request', pr: 6769 }));
});

test('t/2048: the same packet on different PRs does not share a group; an empty packet input is the "default" group of that PR, apart from the label group and from any real packet', () => {
  const p = 'ops/a.mutation-packet.json';
  assert.notEqual(G({ event: 'workflow_dispatch', pr: 1, packet: p }), G({ event: 'workflow_dispatch', pr: 2, packet: p }));
  const d = G({ event: 'workflow_dispatch', pr: 7, packet: '' });
  assert.equal(d, 'mutation-7-default'); assert.equal(d, G({ event: 'workflow_dispatch', pr: 7, packet: undefined }));
  assert.notEqual(d, G({ event: 'pull_request', pr: 7 })); assert.notEqual(d, G({ event: 'workflow_dispatch', pr: 7, packet: p }));
});

test('t/2048: the header explains the groups and the ~15-packet batch limit (the 20-job account limit)', () => {
  assert.match(WF, /CONCURRENCY \(t\/2048\)/); assert.match(WF, /mutation-<PR>-label/); assert.match(WF, /mutation-<PR>-<packet_path>/);
  assert.match(WF, /BATCH LIMIT[\s\S]*about 20 concurrent jobs[\s\S]*at most ~15 packets/);
});

// ---- Quality p/262#211, #212: the neutral step's name logic is EXECUTED, not just matched as text, and must give the same name as checkNameFor ----
import { spawnSync } from 'node:child_process';
import { checkNameFor } from './mutation-gate-report.mjs';

function stepNameSnippet() {
  const j = jobText(WF, 'report');
  const a = j.indexOf('name="mutation-gate"\n'); const b = j.indexOf('jq -n --arg name');
  assert.ok(a >= 0 && b > a, 'the neutral step snippet is found');
  return j.slice(a, b);
}
const bashAvailable = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).status === 0;

test('the neutral step computes the SAME check name as checkNameFor for every kind of packet path (the step is run in bash, not only read)', { skip: bashAvailable ? false : 'bash is not available here' }, () => {
  const snippet = stepNameSnippet();
  const run = (event, packet) => {
    const r = spawnSync('bash', ['-c', `set -euo pipefail; EVENT_NAME="$1"; PACKET="$2"; ${snippet}\nprintf '%s' "$name"`, 'x', event, packet], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${JSON.stringify(packet)}: ${r.stderr}`); return r.stdout;
  };
  const BS = String.fromCharCode(92);
  const packets = ['ops/a.mutation-packet.json', 'a.json', 'ops/sub/b.json', 'a' + BS + 'b.md', 'ops' + BS + 'x' + BS + 'c.json', 'operations/devops/x.md', 'ops/', 'ops//', '/', '', 'a b;$(touch x).json', 'ops/a b.json', 'x'.repeat(300) + '.json', '..', 'ops/..', '.hidden', 'ops/a$b.json', "ops/it's.json", 'ops/-rf.json', '--version', '-x.json'];
  for (const p of packets) for (const ev of ['workflow_dispatch', 'pull_request']) assert.equal(run(ev, p), checkNameFor(ev, p), `${ev} ${JSON.stringify(p).slice(0, 60)}`);
});

test('the neutral step never executes or expands a packet path (a command-substitution lookalike is only a name)', { skip: bashAvailable ? false : 'bash is not available here' }, () => {
  const snippet = stepNameSnippet();
  const r = spawnSync('bash', ['-c', `set -euo pipefail; EVENT_NAME=workflow_dispatch; PACKET='ops/$(echo PWNED > /tmp/pwned-t2045).json'; ${snippet}\nprintf '%s' "$name"`], { encoding: 'utf8' });
  assert.equal(r.stdout, 'mutation-gate / opsechoPWNEDtmppwned-t2045.json'.slice(0, 0) + checkNameFor('workflow_dispatch', 'ops/$(echo PWNED > /tmp/pwned-t2045).json'));
  assert.equal(fs.existsSync('/tmp/pwned-t2045'), false);
});

// t/2121: the pin mutant does not hardcode a SHA, so a bump of actions/setup-node cannot break this test; and it still fails when there is nothing to doctor.
test('t/2121 the setup-node mutant anchor matches by pattern: any 40-hex pin is found, a missing pin or a non-SHA pin is refused', () => {
  const sha = (c) => c.repeat(40);
  assert.ok(SETUP_NODE_PIN.test('- uses: actions/setup-node@' + sha('a') + '  # v6'));
  assert.ok(SETUP_NODE_PIN.test('- uses: actions/setup-node@' + sha('0') + '  # v6'));
  const bumped = 'x\n- uses: actions/setup-node@' + sha('b') + '  # v6\ny\n';
  assert.equal(mutRe(bumped, SETUP_NODE_PIN, 'actions/setup-node@v6'), 'x\n- uses: actions/setup-node@v6\ny\n');
  assert.throws(() => mutRe('nothing here\n', SETUP_NODE_PIN, 'x'), /mutant anchor missing/);
  assert.throws(() => mutRe('- uses: actions/setup-node@v6  # v6\n', SETUP_NODE_PIN, 'x'), /mutant anchor missing/, 'an unpinned line is not a pin to doctor');
  assert.throws(() => mutRe('- uses: actions/setup-node@' + sha('a').slice(1) + '  # v6\n', SETUP_NODE_PIN, 'x'), /mutant anchor missing/, '39 hex digits is not a SHA');
  assert.throws(() => mutRe('- uses: actions/setup-node@' + sha('G') + '  # v6\n', SETUP_NODE_PIN, 'x'), /mutant anchor missing/, 'non-hex is not a SHA');
  assert.ok(SETUP_NODE_PIN.test(WF), 'the real workflow has a setup-node pin to doctor');
});

test('t/2090: the mutate step passes --mutation-cap-min 30 so an exhaustive run (up to 150 sites, ~25 min worst case) is not UNKNOWN at the 10-minute default; the cap fits under the shell timeout, the step timeout and the job timeout', () => {
  const j = jobText(WF, 'mutate');
  const m = /timeout (\d+)m node operations\/devops\/refactorer\/verify\.mjs "\$PACKET" --mutation --mutation-cap-min (\d+) > /.exec(j);
  assert.ok(m, 'the verify line carries --mutation-cap-min');
  const [shellMin, capMin] = [Number(m[1]), Number(m[2])];
  const stepMin = Number(/- name: Run the mutation gate at the PR head\n(?:.*\n)*?        timeout-minutes: (\d+)/.exec(j)[1]);
  const jobMin = Number(/\n    timeout-minutes: (\d+)\n/.exec(j)[1]);
  assert.equal(capMin, 30);
  assert.ok(capMin < shellMin && shellMin < stepMin && stepMin < jobMin, `cap ${capMin} < shell ${shellMin} < step ${stepMin} < job ${jobMin}`);
  assert.ok(!/--mutation-cap-min/.test(jobText(WF, 'report')), 'only the mutate step carries it');
});
