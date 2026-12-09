// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1608 (t/1607): the community glossary backfill runner. `plan` is a READ-ONLY inventory of the published community debates.
 * t/1639: `apply` and `rollback` run Debate Engine's loop (lib/debate/communityGlossaryApply.ts) over communityGlossaryWrite.ts's
 * setCommunityDebateGlossary, via communityGlossaryApplyRun.ts. THEY WRITE prod blobs (apply, unless --dry-run; rollback always):
 * only on the PI's and the Tech Lead's go for that environment.
 *   apply --account-url URL --apply-file F --prior-dir D [--dry-run]   F: JSON array of { id, transcriptSha, glossary, source }
 *   rollback --account-url URL --results D/apply-records.json --prior-dir D [--dry-run]   --dry-run only reads: lists would_restore etc. per item
 * D and the results file must be OUTSIDE every git repo (refused otherwise) and not temp (apply refuses); stdout is counts and
 * community ids only; exit code 2 when an apply stopped early, a written item is not shown by the public read (publicUnverified > 0),
 * or a rollback left an item unrestored. A rollback item skipped_changed_since or skipped_missing was NOT restored but exits 0: read the id list.
 * Both modes need --confirm <storage account>/<community container> matching --account-url and --community-container (default "community"); apply refuses a prior dir that already holds apply-records.json, *.prior.json or *.preread.json (use a new empty one per apply).
 * Unknown arguments are refused (a misspelled --dry-run must not run a real apply).
 *
 *   cd taxonomy-editor
 *   npx tsx src/server/community/communityGlossaryBackfillCli.ts plan --account-url https://<account>.blob.core.windows.net --out plan.json
 *        [--community-container community] [--user-content-container user-content]
 *   npx tsx src/server/community/communityGlossaryBackfillCli.ts plan --account-url URL --ids-file ids.txt --export-dir D
 *        also writes the raw items for the ids in the file (one id per line, or a JSON array) to D/debate-<id>.json, so the glossary
 *        pass can read their transcript and topic. D must be OUTSIDE every git repo (the run refuses otherwise); the raw items
 *        carry the private original_id, so delete D after the run. Still read-only: nothing is written to storage.
 *
 * Auth is DefaultAzureCredential (the account role needs read on the community container). stdout is counts and the community
 * ids only. `--out` holds, per item, { id, approved_at, original_id, transcriptSha, transcriptLength, hasGlossary, version }:
 * original_id is the private pre-share UUID, so that file is internal working data: do not commit or publish it.
 */

import fs from 'fs';
import path from 'path';
import { AzureBlobBackend } from '../storage/azureBlobBackend.js';
import { userContentContainer } from '../storage/userContentContainer.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { makeArgs } from './communityCleanupCliArgs.js';
import { planCommunityGlossary, readRawCommunityDebates } from './communityGlossaryWrite.js';
import { insideAGitRepo, runApply, runRollback, assertConfirmed, exitCodeFor, assertKnownArgs } from './communityGlossaryApplyRun.js';

function readIds(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8').trim();
  const list = text.startsWith('[') ? (JSON.parse(text) as unknown[]) : text.split(/\r?\n/);
  return list.map(v => String(v).trim()).filter(v => v !== '');
}

const args = makeArgs(process.argv);
const { arg, need } = args;

async function runPlan(backend: AzureBlobBackend): Promise<void> {
  const plan = await planCommunityGlossary(backend, { dir: 'community/debates' });
  if (arg('out')) fs.writeFileSync(need('out'), JSON.stringify({ generatedAt: new Date().toISOString(), ...plan }, null, 2), 'utf8');
  let exported: { exported: number; missing: string[] } | undefined;
  if (arg('export-dir')) {
    const dir = path.resolve(need('export-dir'));
    if (insideAGitRepo(dir)) {
      throw new ActionableError({
        goal: 'Export raw community debates for the glossary pass',
        problem: 'The export directory is inside a git repository; the raw items carry the private original_id',
        location: 'communityGlossaryBackfillCli',
        nextSteps: ['Choose a directory outside every repo (for example under your user temp directory), and delete it after the run'],
      });
    }
    const { items, missing } = await readRawCommunityDebates(backend, readIds(need('ids-file')), { dir: 'community/debates' });
    fs.mkdirSync(dir, { recursive: true });
    for (const it of items) fs.writeFileSync(path.join(dir, `debate-${it.id}.json`), it.raw, 'utf8');
    exported = { exported: items.length, missing };
  }
  console.log(JSON.stringify({ counts: plan.counts, ids: plan.items.map(i => i.id), unreadable: plan.unreadable, ...(exported ? { export: exported } : {}) }, null, 2));
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== 'plan' && mode !== 'apply' && mode !== 'rollback') {
    throw new ActionableError({
      goal: 'Inventory, apply or roll back the community glossary backfill',
      problem: `Unknown mode "${mode ?? ''}"`,
      location: 'communityGlossaryBackfillCli',
      nextSteps: ['Run: communityGlossaryBackfillCli.ts plan|apply|rollback --account-url URL ...'],
    });
  }
  assertKnownArgs(process.argv); // before any storage client exists
  const communityContainer = arg('community-container') ?? 'community'; // one value for the backend AND the --confirm check
  const backend = new AzureBlobBackend({
    accountUrl: need('account-url'),
    userContentContainer: arg('user-content-container') ?? userContentContainer(), // never read here; the helper keeps the prod name in one place (t/4733)
    communityContainer,
  });
  if (mode === 'apply' || mode === 'rollback') {
    // WRITES prod blobs unless --dry-run: run only on the PI's and the Tech Lead's go for that environment.
    assertConfirmed(need('account-url'), communityContainer, arg('confirm'));
    const summary = mode === 'apply'
      ? await runApply(backend, { applyFile: need('apply-file'), priorDir: need('prior-dir'), dryRun: process.argv.includes('--dry-run') })
      : await runRollback(backend, { resultsFile: need('results'), priorDir: need('prior-dir'), dryRun: process.argv.includes('--dry-run') });
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = exitCodeFor(summary);
    return;
  }
  await runPlan(backend);
}

main().catch((err) => {
  // Class only: a storage error message can carry a blob name.
  console.error(`communityGlossaryBackfill failed: ${(err as Error)?.name ?? 'Error'}`);
  process.exit(1);
});
