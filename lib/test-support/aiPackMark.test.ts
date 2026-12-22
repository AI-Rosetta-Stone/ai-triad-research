// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

// t/2803, rule 3 of t/2800: a test file that reads the AI data is named `*.aipack.test.ts`, so the platform run can exclude it and the compatibility run can
// include only it. This is a platform test. A file outside the pattern that calls `resolveDataRoot` or names `ai-triad-data` or `.aitriad.json` fails it,
// unless it is on PENDING, the list of other owners' files still to move (4 B, B4). The list only shrinks: an entry whose file no longer matches fails too.
// A file inside the pattern must open its suite with describeAiPack, so an absent data root is a skip or a failure, never a quiet pass.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCAN_DIRS = ['lib', 'taxonomy-editor/src', 'taxonomy-editor/scripts', 'summary-viewer/src', 'workflow-app/src', 'operations', 'scripts', 'tests'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.worktrees', 'dist', 'out', 'coverage', '__fixtures__']);
const TEST_FILE = /\.test\.(ts|tsx|mjs)$/;
const MARKED = /\.aipack\.test\.(ts|tsx|mjs)$/;
const READS_AI_DATA = /resolveDataRoot|ai-triad-data|\.aitriad\.json/;
/** This file and the helper's own test name the strings on purpose. */
const EXEMPT = new Set(['lib/test-support/aiPackMark.test.ts']);

/** Other owners' files that match and are not yet moved (B4). Delete a line when its file is moved or no longer matches; never add one. */
const PENDING: readonly string[] = [
  'lib/debate/__tests__/generate-fixtures.test.ts',
  'lib/debate/claimMapping/claimMappingCli.test.ts',
  'lib/debate/claimVerifySettle.test.ts',
  'lib/debate/debateEngine.calIsolation.test.ts',
  'lib/debate/debateEngine.calSkipWarn.test.ts',
  'lib/debate/debateEngine.evidenceIndexPath.test.ts',
  'lib/debate/evidenceTitleFallback.test.ts',
  'lib/debate/glossaryMatcher.test.ts',
  'lib/debate/harvestOnSave.test.ts',
  'lib/debate/sliceGatePins.test.ts',
  'lib/debate/taxonomyLoadBaseline.test.ts',
  'lib/debate/taxonomyLoader.test.ts',
  'lib/debate/taxonomyLoaderAt.test.ts',
  'lib/debate/taxonomyLoaderCharacterisation.test.ts',
  'lib/debate/taxonomyLoaderContext.test.ts',
  'lib/debate/taxonomyLoaderFor.test.ts',
  'lib/debate/taxonomyLoaderSynthetic.test.ts',
  'lib/dictionary/__tests__/dictionary.test.ts',
  'lib/dictionary/__tests__/vocabulary-lint-ci.test.ts',
  'lib/translation/__tests__/translation.test.ts',
  'operations/devops/actions-cache-budget.test.mjs',
  'operations/devops/actions-cache-prune-workflow.test.mjs',
  'operations/devops/actions-cache-prune.test.mjs',
  'operations/devops/cohesion/test/cohesion.test.mjs',
  'operations/devops/debate-eval-golden.test.mjs',
  'operations/devops/merge-approval-run.test.mjs',
  'operations/devops/merge-guard-predicate.test.mjs',
  'operations/devops/pre-push-env.test.mjs',
  'operations/devops/release-validation.test.mjs',
  'operations/devops/shared-git-hygiene-predicate.test.mjs',
  'summary-viewer/src/main/dataRoot.characterization.test.ts',
  'taxonomy-editor/scripts/__tests__/electronCapture.test.ts',
  'taxonomy-editor/src/main/__tests__/dataRepoUrl.failFast.test.ts',
  'taxonomy-editor/src/main/__tests__/dataRepoUrl.records.test.ts',
  'taxonomy-editor/src/main/__tests__/dataRepoUrl.test.ts',
  'taxonomy-editor/src/main/__tests__/fileIO.getSourcesDir.test.ts',
  'taxonomy-editor/src/main/__tests__/fileIO.worktreeDataRoot.test.ts',
  'taxonomy-editor/src/main/__tests__/sourcesRootResolver.test.ts',
  'taxonomy-editor/src/main/__tests__/validateDataRoot.test.ts',
  'taxonomy-editor/src/renderer/lib/rawGithubBlobUrl.guard.test.ts',
  'taxonomy-editor/src/renderer/utils/validation.data.test.ts',
  'taxonomy-editor/src/server/__tests__/config.projectRoot.test.ts',
  'taxonomy-editor/src/server/__tests__/docTitlesFsUsableTitle.test.ts',
  'taxonomy-editor/src/server/__tests__/proposalFilenameGuard.test.ts',
  'taxonomy-editor/src/server/__tests__/sourcesMinterSurvivors.test.ts',
  'taxonomy-editor/src/server/__tests__/sourcesTokenMinter.test.ts',
  'taxonomy-editor/src/server/__tests__/stagingBootGuard.test.ts',
  'workflow-app/src/main/dataRoot.characterization.test.ts',
  'workflow-app/src/main/pipeline.test.ts',
];

function walk(dir: string, out: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (TEST_FILE.test(e.name)) out.push(path.relative(REPO, full).split(path.sep).join('/'));
  }
}
const files: string[] = [];
for (const d of SCAN_DIRS) if (fs.existsSync(path.join(REPO, d))) walk(path.join(REPO, d), files);
/** The text with block and line comments removed, so a comment that names the data repository does not count. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const EXEMPT_MARK = /^\/\/ aipack-exempt: \S/m;
/** A file reads the AI data when its code (not its comments) says so and it has not declared, with a reason, that it does not. */
const matches = (f: string): boolean => { const text = fs.readFileSync(path.join(REPO, f), 'utf8'); return !EXEMPT_MARK.test(text) && READS_AI_DATA.test(code(text)); };

describe('the *.aipack.test.ts mark (t/2803)', () => {
  it('finds test files in every scanned folder', () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files.some((f) => f.startsWith('lib/'))).toBe(true);
  });

  it('a test file outside the pattern does not read the AI data, unless it is on PENDING', () => {
    const offenders = files.filter((f) => !MARKED.test(f) && !EXEMPT.has(f) && !PENDING.includes(f) && matches(f));
    expect(offenders, 'rename the file to *.aipack.test.ts and open its suite with describeAiPack (lib/test-support/aiPackData.ts); do not add to PENDING').toEqual([]);
  });

  it('a PENDING entry that no longer matches (moved, renamed or cleaned) is removed: the list only shrinks', () => {
    const stale = PENDING.filter((f) => !files.includes(f) || MARKED.test(f) || !matches(f));
    expect(stale).toEqual([]);
  });

  it('every *.aipack.test.* file opens its suite with describeAiPack', () => {
    const bad = files.filter((f) => MARKED.test(f) && !/describeAiPack\(/.test(fs.readFileSync(path.join(REPO, f), 'utf8')));
    expect(bad).toEqual([]);
  });

  it('Shared Lib\'s own files are moved: none of lib/topic, lib/electron-shared, lib/test-support is on PENDING', () => {
    expect(PENDING.filter((f) => /^lib\/(topic|electron-shared|test-support|embeddings|ai-client|schema|taxonomy)\//.test(f))).toEqual([]);
  });
});
