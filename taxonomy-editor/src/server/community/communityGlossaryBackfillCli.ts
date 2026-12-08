// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1608 (t/1607): READ-ONLY inventory of the published community debates, for the glossary backfill. This runner has no write
 * mode: the write is communityGlossaryWrite.ts's setCommunityDebateGlossary, called by Debate Engine's apply step.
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

/** True when `dir` or any parent holds a `.git`: an export there could end up committed. */
function insideAGitRepo(dir: string): boolean {
  // Resolve symlinks on the deepest part that exists, so a link that points into a repo is caught.
  let real = path.resolve(dir);
  const tail: string[] = [];
  while (!fs.existsSync(real) && path.dirname(real) !== real) { tail.unshift(path.basename(real)); real = path.dirname(real); }
  let cur = path.join(fs.realpathSync(real), ...tail);
  for (;;) {
    if (fs.existsSync(path.join(cur, '.git'))) return true;
    const up = path.dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
}

function readIds(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8').trim();
  const list = text.startsWith('[') ? (JSON.parse(text) as unknown[]) : text.split(/\r?\n/);
  return list.map(v => String(v).trim()).filter(v => v !== '');
}

const args = makeArgs(process.argv);
const { arg, need } = args;

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== 'plan') {
    throw new ActionableError({
      goal: 'Inventory the published community debates for the glossary backfill',
      problem: `Unknown mode "${mode ?? ''}"; this runner is read-only and has only "plan"`,
      location: 'communityGlossaryBackfillCli',
      nextSteps: ['Run: communityGlossaryBackfillCli.ts plan --account-url URL --out plan.json'],
    });
  }
  const backend = new AzureBlobBackend({
    accountUrl: need('account-url'),
    userContentContainer: arg('user-content-container') ?? userContentContainer(), // never read here; the helper keeps the prod name in one place (t/4733)
    communityContainer: arg('community-container') ?? 'community',
  });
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

main().catch((err) => {
  // Class only: a storage error message can carry a blob name.
  console.error(`communityGlossaryBackfill failed: ${(err as Error)?.name ?? 'Error'}`);
  process.exit(1);
});
