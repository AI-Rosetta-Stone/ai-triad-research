// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2637 (SO option (a); Lead ruling p/233#1840): the landing-vehicle / one-open-train signal used to
// be a job inside ci.yml, and the draft-state lifecycle events it needs (ready_for_review /
// converted_to_draft) had been added to ci.yml's `pull_request` types — so toggling a PR to draft
// re-ran the ENTIRE required CI matrix and re-opened a pending ci-gate. The fix extracts the signal
// into its own NON-required workflow (.github/workflows/landing-vehicle-check.yml) and drops the draft
// events from ci.yml. The moved trigger keeps ci.yml's branch coverage ([main, 'epic/**']); narrowing
// it to [main] would silently drop every signal on PRs into epic branches (Lead review t/2637#4).
//
// These tests parse the REAL workflow YAML instead of grepping source. They load each workflow through
// the repo's actual loader, .github/ci/check-workflow-yaml.py: _NoDuplicateKeysLoader (a SafeLoader
// subclass that also refuses a mapping with a duplicate key, which GitHub would refuse) and _trigger
// (YAML 1.1 resolves the key `on` to the boolean True). .github/ci/workflow-lint.py is text-based and
// parses no YAML, so it is deliberately NOT used here. A parsed-config test establishes the INTENDED
// event subscriptions; it is not a live GitHub dispatch test — the separate check-pr-vehicle behavioral
// tests cover the vehicle logic. This suite fails loudly when PyYAML is unavailable (a gate that cannot
// run is not a pass).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const CHECK_WORKFLOW_YAML = path.join(ROOT, '.github', 'ci', 'check-workflow-yaml.py');
const REQUIRED_CONTEXTS = path.join(ROOT, '.github', 'ci', 'required-contexts.json');

// python + PyYAML, exactly like check-workflow-yaml.test.mjs: this suite carries no Node YAML
// dependency and fails explicitly when the parser is missing rather than silently passing.
const PY = ['python3', 'python'].find((c) => spawnSync(c, ['-c', 'import sys'], { stdio: 'ignore' }).status === 0);

test('the environment has python with PyYAML (this suite fails without it, by design)', () => {
  assert.ok(PY, 'no working python3/python on PATH');
  const r = spawnSync(PY, ['-I', '-c', 'import yaml'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `PyYAML is not importable by ${PY}: ${r.stderr}. Install it: pip install 'PyYAML==6.0.3'`);
});

// Parse the workflows through the repo's ACTUAL loader and return, per workflow, the intended-
// subscription facts: the pull_request trigger's types and branches, the job ids, and any check_file
// violations. Paths arrive as a JSON argv blob, so nothing is interpolated into the source.
const PARSE_SCRIPT = `
import importlib.util, json, sys
files = json.loads(sys.argv[1])
spec = importlib.util.spec_from_file_location('cwy', sys.argv[2])
cwy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cwy)
import yaml
out = {}
for label, p in files.items():
    with open(p, encoding='utf-8-sig') as fh:
        doc = yaml.load(fh.read(), Loader=cwy._NoDuplicateKeysLoader)
    trigger = cwy._trigger(doc)
    pr = trigger.get('pull_request') if isinstance(trigger, dict) else None
    pr = pr if isinstance(pr, dict) else {}
    out[label] = {
        'types': pr.get('types'),
        'branches': pr.get('branches'),
        'jobs': sorted((doc.get('jobs') or {}).keys()),
        'violations': [m for (_l, _c, m) in cwy.check_file(p)],
    }
print(json.dumps(out))
`;

function parseWorkflows() {
  const files = {
    ci: path.join(ROOT, '.github', 'workflows', 'ci.yml'),
    lv: path.join(ROOT, '.github', 'workflows', 'landing-vehicle-check.yml'),
  };
  const r = spawnSync(PY, ['-I', '-c', PARSE_SCRIPT, JSON.stringify(files), CHECK_WORKFLOW_YAML], { encoding: 'utf8' });
  assert.equal(r.status, 0, `the real YAML loader (check-workflow-yaml.py) failed to parse the workflows: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

let cache;
function workflows() {
  if (!cache) cache = parseWorkflows();
  return cache;
}

test('t/2637: ci.yml no longer triggers the required matrix on a draft toggle, but keeps the code-change events', () => {
  const ci = workflows().ci;
  assert.deepEqual(ci.violations, [], `ci.yml must parse cleanly through the real loader: ${ci.violations.join('; ')}`);
  assert.deepEqual(ci.types, ['opened', 'synchronize', 'reopened', 'edited'], 'ci.yml pull_request.types must be exactly the code-change events');
  for (const draft of ['ready_for_review', 'converted_to_draft']) {
    assert.ok(!ci.types.includes(draft), `ci.yml pull_request.types must NOT carry ${draft}: it re-ran the entire required matrix on every draft toggle`);
  }
  // Lead review t/2637#4 (1): the moved trigger keeps ci.yml's branch coverage.
  assert.deepEqual(ci.branches, ['main', 'epic/**'], 'ci.yml pull_request.branches must preserve [main, epic/**]');
});

test('t/2637: the draft-state lifecycle pair lives in the dedicated landing-vehicle-check workflow, with branch coverage preserved', () => {
  const lv = workflows().lv;
  assert.deepEqual(lv.violations, [], `landing-vehicle-check.yml must parse cleanly through the real loader: ${lv.violations.join('; ')}`);
  assert.ok(Array.isArray(lv.types), 'landing-vehicle-check.yml pull_request.types must be a list');
  for (const event of ['opened', 'synchronize', 'reopened', 'edited', 'ready_for_review', 'converted_to_draft']) {
    assert.ok(lv.types.includes(event), `landing-vehicle-check.yml pull_request.types must carry ${event}`);
  }
  // Lead review t/2637#4 (1): the moved trigger must NOT narrow ci.yml's branch coverage to [main].
  assert.deepEqual(lv.branches, ['main', 'epic/**'], 'landing-vehicle-check.yml pull_request.branches must preserve [main, epic/**], not narrow to [main]');
});

test('t/2637: landing-vehicle-check is a job of its own workflow and stays a non-required signal', () => {
  const { ci, lv } = workflows();
  assert.ok(lv.jobs.includes('landing-vehicle-check'), 'the new workflow must define the landing-vehicle-check job');
  assert.ok(!ci.jobs.includes('landing-vehicle-check'), 'ci.yml must no longer define the landing-vehicle-check job (it moved out)');
  const required = JSON.parse(fs.readFileSync(REQUIRED_CONTEXTS, 'utf8'));
  const entries = required.required_contexts || [];
  assert.ok(!entries.some((e) => e.context === 'landing-vehicle-check'), 'landing-vehicle-check must stay a NON-required context');
  assert.ok(!entries.some((e) => e.workflow === '.github/workflows/landing-vehicle-check.yml'), 'no required context may be posted by landing-vehicle-check.yml');
});