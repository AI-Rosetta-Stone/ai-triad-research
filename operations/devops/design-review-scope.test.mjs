// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Run: node --test operations/devops/design-review-scope.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUserFacing, isUserFacingPath } from './design-review-scope.mjs';

test('renderer .tsx/.css under taxonomy-editor/src/renderer is user-facing', () => {
  assert.equal(isUserFacingPath('taxonomy-editor/src/renderer/components/x/Thing.tsx'), true);
  assert.equal(isUserFacingPath('taxonomy-editor/src/renderer/App.css'), true);
});

test('summary-viewer src is user-facing; a src tree under any other root is not (t/2005)', () => {
  assert.equal(isUserFacingPath('some-other-app/src/components/Chart.tsx'), false);
  assert.equal(isUserFacingPath('summary-viewer/src/App.css'), true);
});

test('introCopy.ts and index.html are user-facing even though they are not .tsx/.css under those dirs', () => {
  assert.equal(isUserFacingPath('lib/electron-shared/introCopy.ts'), true);
  assert.equal(isUserFacingPath('taxonomy-editor/src/renderer/index.html'), true);
  assert.equal(isUserFacingPath('index.html'), true);
});

test('test/fixture files under a user-facing dir are excluded', () => {
  assert.equal(isUserFacingPath('taxonomy-editor/src/renderer/components/x/Thing.test.tsx'), false);
  assert.equal(isUserFacingPath('taxonomy-editor/src/renderer/components/__tests__/Thing.tsx'), false);
  assert.equal(isUserFacingPath('taxonomy-editor/src/renderer/components/__fixtures__/sample.tsx'), false);
  assert.equal(isUserFacingPath('summary-viewer/src/components/Chart.spec.tsx'), false);
});

test('a non-user-facing path (server, bridge, ps, non-renderer) is not user-facing', () => {
  assert.equal(isUserFacingPath('operations/devops/enqueue-pr.mjs'), false);
  assert.equal(isUserFacingPath('taxonomy-editor/src/server/routes/oped.ts'), false);
  assert.equal(isUserFacingPath('taxonomy-editor/src/main/ipc/bridge.ts'), false);
  assert.equal(isUserFacingPath('scripts/AITriad/Public/Get-Thing.ps1'), false);
});

test('a .ts (not .tsx/.css) file under renderer is not user-facing (only .tsx/.css match the dir rule)', () => {
  assert.equal(isUserFacingPath('taxonomy-editor/src/renderer/utils/helper.ts'), false);
});

test('isUserFacingPath handles null/empty/undefined without throwing', () => {
  assert.equal(isUserFacingPath(null), false);
  assert.equal(isUserFacingPath(undefined), false);
  assert.equal(isUserFacingPath(''), false);
});

test('isUserFacing: true when ANY file in the set is user-facing, false when none are', () => {
  assert.equal(isUserFacing(['operations/devops/enqueue-pr.mjs', 'taxonomy-editor/src/renderer/App.css']), true);
  assert.equal(isUserFacing(['operations/devops/enqueue-pr.mjs', 'docs/foo.md']), false);
  assert.equal(isUserFacing([]), false);
  assert.equal(isUserFacing(undefined), false);
});

test('isUserFacing accepts either plain path strings or {path} objects (gh pr view --json files shape)', () => {
  assert.equal(isUserFacing([{ path: 'taxonomy-editor/src/renderer/App.css' }]), true);
  assert.equal(isUserFacing([{ path: 'docs/foo.md' }]), false);
});

// ---------------- t/2881, t/2883: the debate PROMPT files are no longer Design-gated (null reviews: 14 PRs, every one Design-exempt) ----------------
// The real exported isUserFacing / isUserFacingPath, no stubs. Run against the pre-change module these tests fail (see the PR body).

// PR #8263's changed-file list at head 17c681326121468ec8257087b9b7758cbd9325ba (`gh api repos/<repo>/pulls/8263/files`), the regression fixture the Lead named. Its only gated files were prompt paths.
const PR_8263_FILES = [
  'lib/debate/argumentNetwork.test.ts',
  'lib/debate/argumentNetwork/prompts.ts',
  'lib/debate/calibration-config.json',
  'lib/debate/calibrationLogger/behaviourRevision.generated.ts',
  'lib/debate/claimExtractionPipeline/extract.ts',
  'lib/debate/claimExtractionPipeline/priorClaimsSelector.test.ts',
  'lib/debate/claimExtractionPipeline/priorClaimsSelector.ts',
  'lib/debate/helpers.test.ts',
  'lib/debate/helpers.ts',
  'lib/debate/orchestration.ts',
  'lib/debate/phaseTransitions.test.ts',
  'lib/debate/phaseTransitions.ts',
  'lib/debate/prompts/turn-pipeline.ts',
  'lib/debate/turnPipeline/microFix.commitHints.test.ts',
  'lib/debate/turnPipeline/microFix.ts',
];
const REMOVED_PROMPT_PATHS = [
  'lib/debate/prompts.ts',
  'lib/debate/argumentNetwork/prompts.ts',
  'lib/debate/prompts/turn-pipeline.ts',
  'lib/debate/prompts/anything/deeper.ts',
  'taxonomy-editor/src/renderer/hooks/useDebateStore/shared/prompts.ts',
];
const KEPT_GATED_PATHS = [
  'lib/debate/entrySummaries.ts',
  'lib/debate/factCheckFinding.ts',
  'lib/debate/factCheckValidator.ts',
  'lib/debate/synthesisOrder.ts',
  'lib/debate/synthesisPipeline.ts',
  'lib/debate/synthesisPhases.ts',
  'lib/debate/inquirySynthesis.ts',
  'lib/debate/explorationSummary.ts',
  'lib/debate/debateExport.ts',
  'lib/debate/formatters.ts',
  'lib/debate/types/synthesis.ts',
  'taxonomy-editor/src/renderer/hooks/useDebateStore/shared/factCheckFormat.ts',
  'taxonomy-editor/src/renderer/components/DebatePanel.tsx',
  'taxonomy-editor/src/renderer/styles/app.css',
  'taxonomy-editor/src/renderer/index.html',
  'lib/electron-shared/introCopy.ts',
  'index.html',
];

test('t/2883: PR #8263 (its only gated files were prompt paths) is NOT user-facing any more', () => {
  assert.equal(PR_8263_FILES.length, 15);
  assert.equal(isUserFacing(PR_8263_FILES), false);
  assert.equal(isUserFacing(PR_8263_FILES.map((path) => ({ path }))), false, 'the gh {path} shape gives the same answer');
});

test('t/2883: each removed prompt path is not user-facing, alone', () => {
  for (const p of REMOVED_PROMPT_PATHS) {
    assert.equal(isUserFacingPath(p), false, p);
    assert.equal(isUserFacing([p]), false, p);
  }
});

test('t/2883: every kept debate module and every renderer/index/introCopy path is still user-facing, alone', () => {
  for (const p of KEPT_GATED_PATHS) assert.equal(isUserFacingPath(p), true, p);
});

test('t/2883: a mixed PR is user-facing if it holds ANY kept path, and not if it holds only removed ones', () => {
  assert.equal(isUserFacing([...PR_8263_FILES, 'lib/debate/formatters.ts']), true, 'prompts plus a kept output module');
  assert.equal(isUserFacing([...PR_8263_FILES, 'taxonomy-editor/src/renderer/components/DebatePanel.tsx']), true, 'prompts plus a renderer tsx');
  assert.equal(isUserFacing([...PR_8263_FILES, 'lib/electron-shared/introCopy.ts']), true, 'prompts plus introCopy');
  assert.equal(isUserFacing(REMOVED_PROMPT_PATHS), false, 'only removed prompt paths');
});

test('t/2883 (TL t/2883#2, Design t/2882#4): the prompt catalog is NOT added to the gate; negative pin for the .ts paths', () => {
  for (const p of [
    'taxonomy-editor/src/renderer/data/promptCatalog.ts',
    'taxonomy-editor/src/renderer/data/promptCatalog.debate.ts',
    'taxonomy-editor/src/renderer/data/promptCatalog.taxonomy.ts',
  ]) {
    assert.equal(isUserFacingPath(p), false, p + ' is a .ts file under the renderer; the renderer rule never gated it and this change does not');
    assert.equal(isUserFacing([p]), false, p);
  }
});

test('t/2883: the exemptions around the removed paths are unchanged (generated, exp-*, tests stay not user-facing; a lookalike prompt path is not gated)', () => {
  assert.equal(isUserFacingPath('lib/debate/calibrationLogger/behaviourRevision.generated.ts'), false);
  assert.equal(isUserFacingPath('lib/debate/exp-1438-results/x.ts'), false);
  assert.equal(isUserFacingPath('lib/debate/prompts.test.ts'), false);
  assert.equal(isUserFacingPath('lib/debate/promptsAndMore.ts'), false);
});
