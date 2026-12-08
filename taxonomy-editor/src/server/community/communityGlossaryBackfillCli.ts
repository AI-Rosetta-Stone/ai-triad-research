// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1608 (t/1607): READ-ONLY inventory of the published community debates, for the glossary backfill. This runner has no write
 * mode: the write is communityGlossaryWrite.ts's setCommunityDebateGlossary, called by Debate Engine's apply step.
 *
 *   cd taxonomy-editor
 *   npx tsx src/server/community/communityGlossaryBackfillCli.ts plan --account-url https://<account>.blob.core.windows.net --out plan.json
 *        [--community-container community] [--user-content-container user-content]
 *
 * Auth is DefaultAzureCredential (the account role needs read on the community container). stdout is counts and the community
 * ids only. `--out` holds, per item, { id, approved_at, original_id, transcriptSha, transcriptLength, hasGlossary, version }:
 * original_id is the private pre-share UUID, so that file is internal working data: do not commit or publish it.
 */

import fs from 'fs';
import { AzureBlobBackend } from '../storage/azureBlobBackend.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { makeArgs } from './communityCleanupCliArgs.js';
import { planCommunityGlossary } from './communityGlossaryWrite.js';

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
    userContentContainer: arg('user-content-container') ?? 'user-content',
    communityContainer: arg('community-container') ?? 'community',
  });
  const plan = await planCommunityGlossary(backend, { dir: 'community/debates' });
  if (arg('out')) fs.writeFileSync(need('out'), JSON.stringify({ generatedAt: new Date().toISOString(), ...plan }, null, 2), 'utf8');
  console.log(JSON.stringify({ counts: plan.counts, ids: plan.items.map(i => i.id), unreadable: plan.unreadable }, null, 2));
}

main().catch((err) => {
  // Class only: a storage error message can carry a blob name.
  console.error(`communityGlossaryBackfill failed: ${(err as Error)?.name ?? 'Error'}`);
  process.exit(1);
});
