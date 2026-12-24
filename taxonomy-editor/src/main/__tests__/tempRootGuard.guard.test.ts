// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2240 (incident t/2238): a ratchet over the main-process tests. A test that mutates the disk with a bare fs call is only safe if its
// target is built from its own temp folder; when the target comes from the app's resolver (getActiveTaxonomyDirPath(), resolveDataPath(),
// getDataRootPath(), AI_TRIAD_DATA_ROOT) a resolver bug sends the test into real data. So:
//   1. a test that sets AI_TRIAD_DATA_ROOT or calls one of the app's path functions may NOT call fs write/delete functions directly:
//      it goes through guardedFs(root) from lib/electron-shared/__tests__/tempRootGuard.js, which refuses a target outside the test's temp root (no pending list for these);
//   2. every other test that still calls them directly is listed in PENDING with its exact number of calls. The list can only shrink: a new
//      file, or more calls in a listed file, fails here, and the two CEILING numbers go down when entries are converted or removed.
// Reads (readFileSync, existsSync) are never counted. Comments are ignored.
// t/2250: the same ratchet covers the other desktop-side test folders (lib/electron-shared, summary-viewer/src/main, workflow-app/src/main),
// keyed by repo-relative path in PENDING_OTHER. Rule 1 (no direct fs calls in a test that reaches the app's paths) stays for the
// taxonomy-editor tests only: the other folders' characterisation tests call resolveDataPath() against a mocked, temp project root and write
// only there, so for them the ratchet (no new direct call, no growth) is the guard.

import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const TESTS_DIR = path.resolve(import.meta.dirname);
const REPO_ROOT = path.resolve(TESTS_DIR, '../../../..');
const OTHER_AREAS = ['lib/electron-shared', 'summary-viewer/src/main', 'workflow-app/src/main'];
// The shared guard helper's own test (t/2251) writes only inside its own mkdtemp folder.
const OTHER_EXEMPT = new Set(['lib/electron-shared/__tests__/tempRootGuard.test.ts']);
// This one tests the ratchet itself and writes nothing.
const EXEMPT = new Set(['tempRootGuard.guard.test.ts']);

const MUTATORS = 'writeFileSync|appendFileSync|mkdirSync|rmSync|rmdirSync|unlinkSync|copyFileSync|renameSync|writeFile|appendFile|mkdir|rm|rmdir|unlink|copyFile|rename';
const RAW_CALL = new RegExp(`(?<![\\w.])(?:fs|fsp|fsPromises|nodeFs|realFs)\\.(?:promises\\.)?(?:${MUTATORS})\\(`, 'g');
const NAMED_IMPORT = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*['"](?:node:)?fs(?:/promises)?['"]`, 'g');
const REACHES_APP_PATHS = /AI_TRIAD_DATA_ROOT\s*=(?!=)|getActiveTaxonomyDirPath\(|\bresolveDataPath\(|\bgetDataRootPath\(/;

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
}

/** The number of direct fs write/delete calls in a test file (`tfs.` and other wrappers are not counted). */
export function rawMutatingCalls(source: string): number {
  const code = stripComments(source);
  let n = (code.match(RAW_CALL) ?? []).length;
  for (const m of code.matchAll(NAMED_IMPORT)) {
    for (const spec of m[1].split(',').map((x) => x.trim()).filter(Boolean)) {
      const [orig, alias = orig] = spec.split(/\s+as\s+/);
      if (new RegExp(`^(?:${MUTATORS})$`).test(orig)) n += (code.match(new RegExp(`(?<![\\w.])${alias}\\(`, 'g')) ?? []).length;
    }
  }
  return n;
}

// Tests that still mutate the disk directly and do NOT reach for the app's own paths (their targets come from their own mkdtemp folder or
// from a mocked fileIO). Exact call counts. Shrink-only: convert a file to guardedFs(root), then delete its line and lower the ceilings.
const PENDING: Record<string, number> = {
  'aiCallLog.test.ts': 2,
  'aiHandlers.calibrationHistory.test.ts': 5,
  'aiHandlers.callLog.test.ts': 1,
  'apiKeyStore.test.ts': 3,
  'briefExportHandlers.test.ts': 2,
  'chatIO.nullGuard.test.ts': 3,
  'dataRepoUrl.failFast.test.ts': 1,
  'dataUpdateCheckerSingleFlight.test.ts': 2,
  'dataWriteLog.test.ts': 4,
  'debateGlossaryIO.test.ts': 4,
  'debateIO.extractSummary.test.ts': 4,
  'debateIO.glossary.test.ts': 4,
  'debateIO.inquiryOrigin.test.ts': 3,
  'debateIO.lockHolder.test.ts': 1,
  'debateIO.persistence.test.ts': 1,
  'debateIO.saveEnrich.test.ts': 1,
  'desktopLinkKinds.test.ts': 3,
  'documentFileReader.test.ts': 12,
  'embeddings.ollamaBaseUrl.test.ts': 3,
  'embeddings.updateNodeEmbeddings.test.ts': 3,
  'flightRecorderDump.test.ts': 2,
  'flightRecorderViewer.test.ts': 6,
  'glossaryLinkIpc.test.ts': 2,
  'glossarySave.test.ts': 4,
  'inquiryHandlers.soulResolver.test.ts': 2,
  'inquiryHandlers.stageProgress.test.ts': 2,
  'inquiryHandlers.stageTimings.test.ts': 2,
  'inquiryHandlers.supersededGrounding.test.ts': 3,
  'inquiryHandlers.test.ts': 16,
  'legacyChunkManifest.test.ts': 1,
  'linkTargetSearch.test.ts': 2,
  'localEvidenceReader.test.ts': 5,
  'modelConfigCache.test.ts': 7,
  'nodeDeleteLog.test.ts': 2,
  'ollamaRemote.test.ts': 2,
  'opedIO.list.test.ts': 8,
  'opedIO.test.ts': 3,
  'prefsHandlers.test.ts': 4,
  'pullDataUpdates.noAutoCommit.test.ts': 3,
  'saveTaxonomyHistory.test.ts': 8,
  'sourceHandlers.documentEvidence.test.ts': 2,
  'sourceHandlers.test.ts': 3,
  'sourceHandlersDocTitles.test.ts': 3,
  'sourcesRootResolver.test.ts': 2,
  'systemHandlers.pickDocumentByPath.test.ts': 7,
  'systemHandlers.test.ts': 3,
};
const PENDING_FILES_CEILING = 46; // the number of lines above; lower it when a line goes
const PENDING_CALLS_CEILING = 166; // the sum of the numbers above; lower it when a number goes down

// The other areas' tests that still call fs write/delete directly (t/2250). Repo-relative keys, exact call counts, shrink-only like PENDING.
const PENDING_OTHER: Record<string, number> = {
  'lib/electron-shared/dataRootResolver.test.ts': 8,
  'lib/electron-shared/modelsDrift.test.ts': 3,
  'summary-viewer/src/main/dataRoot.characterization.test.ts': 11,
  'summary-viewer/src/main/ollamaSettings.test.ts': 4,
  'workflow-app/src/main/commitScope.test.ts': 4,
  'workflow-app/src/main/dataRoot.characterization.test.ts': 8,
  'workflow-app/src/main/pipeline.test.ts': 21,
};
const OTHER_FILES_CEILING = 7; // the number of lines of PENDING_OTHER; lower it when a line goes
const OTHER_CALLS_CEILING = 59; // the sum of the numbers of PENDING_OTHER; lower it when a number goes down

function listTests(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.name === 'node_modules') continue;
    if (e.isDirectory()) out.push(...listTests(rel));
    else if (/\.test\.(tsx?|mjs)$/.test(e.name)) out.push(rel);
  }
  return out;
}
const otherFiles = OTHER_AREAS.flatMap(listTests).filter((f) => !OTHER_EXEMPT.has(f)).sort();
const otherCounts = new Map(otherFiles.map((f) => [f, rawMutatingCalls(fs.readFileSync(path.join(REPO_ROOT, f), 'utf-8'))]));

const files = fs.readdirSync(TESTS_DIR).filter((f) => /\.test\.tsx?$/.test(f) && !EXEMPT.has(f)).sort();
const counts = new Map(files.map((f) => [f, rawMutatingCalls(fs.readFileSync(path.join(TESTS_DIR, f), 'utf-8'))]));

describe('main-process tests do not mutate the disk through the app resolver without the temp-root guard (t/2240)', () => {
  it('finds the test files and the helper', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(fs.existsSync(path.join(REPO_ROOT, 'lib/electron-shared/__tests__/tempRootGuard.ts'))).toBe(true);
  });

  it('counts a bare fs call, a named import call and a promises call, and ignores tfs., comments and reads', () => {
    expect(rawMutatingCalls("fs.writeFileSync(p, 'x');")).toBe(1);
    expect(rawMutatingCalls("await fs.promises.rm(p, { recursive: true });")).toBe(1);
    expect(rawMutatingCalls("import { rmSync as rm1 } from 'fs';\nrm1(p);")).toBe(1); // an alias of a listed function is followed
    expect(rawMutatingCalls("import { rmSync, readFileSync } from 'node:fs';\nrmSync(p); readFileSync(p);")).toBe(1);
    expect(rawMutatingCalls("tfs.writeFileSync(p, 'x'); fs.readFileSync(p); fs.existsSync(p);\n// fs.rmSync(p)\n/* fs.mkdirSync(p) */")).toBe(0);
  });

  it('a test that sets AI_TRIAD_DATA_ROOT or calls an app path function has no direct fs write or delete (use guardedFs)', () => {
    const offenders = files.filter((f) => {
      const src = stripComments(fs.readFileSync(path.join(TESTS_DIR, f), 'utf-8'));
      return REACHES_APP_PATHS.test(src) && (counts.get(f) ?? 0) > 0;
    });
    expect(offenders, 'convert these to guardedFs(root) from lib/electron-shared/__tests__/tempRootGuard.js').toEqual([]);
  });

  it('every other file with a direct fs write or delete is on the pending list with at least its own call count', () => {
    const unlisted = files.filter((f) => (counts.get(f) ?? 0) > (PENDING[f] ?? 0));
    expect(unlisted, 'new direct fs mutation: use guardedFs(root); do not add to PENDING').toEqual([]);
  });

  it('a pending entry that no longer has that many calls is lowered or removed (the list only shrinks)', () => {
    const stale = Object.keys(PENDING).filter((f) => (counts.get(f) ?? -1) !== PENDING[f]);
    expect(stale, 'update the number to the current count, or delete the line, and lower the ceilings').toEqual([]);
  });

  it('the ceilings equal the list, so a new line cannot be added without raising a number a reviewer sees', () => {
    expect(Object.keys(PENDING).length).toBe(PENDING_FILES_CEILING);
    expect(Object.values(PENDING).reduce((a, b) => a + b, 0)).toBe(PENDING_CALLS_CEILING);
  });
});

describe('the same ratchet over lib/electron-shared, summary-viewer/src/main and workflow-app/src/main (t/2250)', () => {
  it('finds test files in every folder', () => {
    for (const area of OTHER_AREAS) expect(otherFiles.some((f) => f.startsWith(`${area}/`)), area).toBe(true);
  });

  it('a file with a direct fs write or delete is on PENDING_OTHER with at least its own call count', () => {
    const unlisted = otherFiles.filter((f) => (otherCounts.get(f) ?? 0) > (PENDING_OTHER[f] ?? 0));
    expect(unlisted, 'new direct fs mutation: use a guarded fs (see lib/electron-shared/__tests__/tempRootGuard.ts); do not add to PENDING_OTHER').toEqual([]);
  });

  it('a PENDING_OTHER entry that no longer has that many calls is lowered or removed (the list only shrinks)', () => {
    const stale = Object.keys(PENDING_OTHER).filter((f) => (otherCounts.get(f) ?? -1) !== PENDING_OTHER[f]);
    expect(stale, 'update the number to the current count, or delete the line, and lower the ceilings').toEqual([]);
  });

  it('the ceilings equal the list', () => {
    expect(Object.keys(PENDING_OTHER).length).toBe(OTHER_FILES_CEILING);
    expect(Object.values(PENDING_OTHER).reduce((a, b) => a + b, 0)).toBe(OTHER_CALLS_CEILING);
  });
});
