// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2888: unit and real red/green fixture tests for the local precheck.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { globToRegExp, selectExtraChecks, main } from './precheck.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('changed-file glob matching selects the extra classes', () => {
  assert.ok(globToRegExp('lib/**/*.ts').test('lib/debate/a.ts'));
  assert.ok(!globToRegExp('lib/**/*.ts').test('lib/debate/prompts/a.css'));
  assert.deepEqual(selectExtraChecks(['.github/ci/tier-paths.json']).map((x) => x.id), ['tier-paths']);
  assert.deepEqual(selectExtraChecks(['taxonomy-editor/src/renderer/styles.css']).map((x) => x.id), ['theme-tokens']);
  assert.ok(selectExtraChecks(['taxonomy-editor/src/renderer/hooks/x.ts']).map((x) => x.id).includes('document-topic'));
  assert.deepEqual(selectExtraChecks(['lib/eslint-rules/x.ts']).map((x) => x.id), ['camp-literal-baseline']);
  assert.deepEqual(selectExtraChecks(['.github/workflows/new.yml']).map((x) => x.id), ['scheduled-workflow-list']);
});

test('--list reports no failures and runs no test process', () => {
  const out = [];
  const code = main(
    ['--changed', 'taxonomy-editor/src/renderer/styles.css', '--list', '--repo', REPO],
    { log: (line) => out.push(line), err: (line) => out.push(line) },
  );
  assert.equal(code, 0);
  assert.ok(out.some((line) => line.includes('theme-tokens')));
});

function runMain(changed) {
  const out = [];
  const errs = [];
  const code = main(
    ['--changed', changed, '--repo', REPO],
    { log: (line) => out.push(line), err: (line) => errs.push(line) },
  );
  return { code, out: out.join('\n'), err: errs.join('\n') };
}

test('real red/green fixtures for every precheck class', { timeout: 600000 }, () => {
  const cases = [
    { id: 'camp-literal-baseline', changed: 'lib/debate/helpers.ts', file: path.join(REPO, 'lib/debate/helpers.ts'), apply: (text) => text + '\nexport const precheckCampLiteralFixture = "Accelerationist";\n', restore: true, output: 'camp-literal-baseline' },
    { id: 'behaviour-revision', changed: 'lib/debate/calibrationLogger/behaviourRevision.generated.ts', file: path.join(REPO, 'lib/debate/calibrationLogger/behaviourRevision.generated.ts'), apply: (text) => text.replace(/BEHAVIOUR_REVISION = '[^']+'/, "BEHAVIOUR_REVISION = '000000000000'"), restore: true, output: 'behaviour-revision' },
    { id: 'tier-paths', changed: '.github/ci/tier-paths.json', file: path.join(REPO, '.github/ci/tier-paths.json'), apply: (text) => { const j = JSON.parse(text); j.r1Paths = []; j.r1Globs = []; return JSON.stringify(j, null, 2); }, restore: true, output: 'tier-paths' },
    { id: 'theme-tokens', changed: 'taxonomy-editor/src/renderer/styles.css', file: path.join(REPO, 'taxonomy-editor/src/renderer/styles.css'), apply: (text) => text + '\n.precheck-fixture { color: var(--precheck-nonexistent-token); }\n', restore: true, output: 'theme-tokens' },
    { id: 'document-topic', changed: 'taxonomy-editor/src/renderer/hooks/precheckFixture.ts', file: path.join(REPO, 'taxonomy-editor/src/renderer/hooks/precheckFixture.ts'), apply: () => "import { documentTopic } from '../topic/documentTopic';\nexport const precheckFixture = documentTopic();\n", restore: false, output: 'document-topic' },
  ];

  for (const fixture of cases) {
    const existed = fs.existsSync(fixture.file);
    const original = existed ? fs.readFileSync(fixture.file, 'utf8') : null;
    try {
      fs.writeFileSync(fixture.file, fixture.apply(original ?? ''), 'utf8');
      if (fixture.id === 'scheduled-workflow-list') {
        const mutated = JSON.parse(fs.readFileSync(fixture.file, 'utf8'));
        assert.equal(mutated.workflows.some((w) => w.file === 'sbom.yml'), false, 'schedule fixture must remove sbom.yml');
      }
      const red = runMain(fixture.changed);
      assert.notEqual(red.code, 0, `${fixture.id} red run: ${red.err || red.out}`);
      assert.match(red.err + red.out, new RegExp(fixture.output), `${fixture.id} red run did not name the check`);
      console.log(`RED ${fixture.id}:\n${red.err || red.out}`);
    } finally {
      if (fixture.restore) fs.writeFileSync(fixture.file, original ?? '', 'utf8');
      else if (existed) fs.writeFileSync(fixture.file, original ?? '', 'utf8');
      else fs.rmSync(fixture.file, { force: true });
    }

    const green = runMain(fixture.changed);
    assert.equal(green.code, 0, `${fixture.id} green run: ${green.err || green.out}`);
    console.log(`GREEN ${fixture.id}:\n${green.err || green.out}`);
  }
});

test('scheduled workflow real red/green fixture', () => {
  const file = path.join(REPO, 'operations/devops/scheduled-workflows.json');
  const original = fs.readFileSync(file, 'utf8');
  try {
    const j = JSON.parse(original);
    j.workflows = j.workflows.filter((w) => w.file !== 'sbom.yml');
    fs.writeFileSync(file, JSON.stringify(j, null, 2), 'utf8');
    const red = runMain('operations/devops/scheduled-workflows.json');
    assert.notEqual(red.code, 0, red.err || red.out);
    assert.match(red.err + red.out, /scheduled-workflow-list/);
  } finally {
    fs.writeFileSync(file, original, 'utf8');
  }
  const green = runMain('operations/devops/scheduled-workflows.json');
  assert.equal(green.code, 0, green.err || green.out);
});
