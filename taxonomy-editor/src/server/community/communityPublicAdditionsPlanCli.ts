// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1838 step 1: READ-ONLY dry-run of the public-additions backfill (communityPublicAdditionsPlan.ts). This CLI has no write mode.
 *
 *   cd taxonomy-editor
 *   npx tsx src/server/community/communityPublicAdditionsPlanCli.ts --account-url https://<account>.blob.core.windows.net \
 *        --published-ids-file ids.json [--out plan.json] [--community-container community] [--user-content-container user-content]
 *
 * --published-ids-file: the node ids of the environment's PUBLISHED taxonomy (the three POV files and situations), a JSON array or
 * one id per line; an empty list is refused (the projector would then drop every reference, as in a failed lookup).
 * Auth is DefaultAzureCredential (read on the community container). stdout is counts and community ids per status; --out (outside
 * every git repo) holds the per-debate rows. Neither holds original_id or content.
 */

import fs from 'fs';
import path from 'path';
import { AzureBlobBackend } from '../storage/azureBlobBackend.js';
import { userContentContainer } from '../storage/userContentContainer.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { makeArgs } from './communityCleanupCliArgs.js';
import { insideAGitRepo } from './communityGlossaryApplyRun.js';
import { planPublicAdditionsBackfill } from './communityPublicAdditionsPlan.js';

const KNOWN = new Set(['--account-url', '--published-ids-file', '--out', '--community-container', '--user-content-container']);

function assertKnown(argv: string[]): void {
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i += 2) {
    if (!KNOWN.has(rest[i]) || rest[i + 1] === undefined) {
      throw new ActionableError({ goal: 'Run the public-additions dry-run', problem: `Unknown or malformed argument "${String(rest[i]).slice(0, 40)}"`, location: 'communityPublicAdditionsPlanCli', nextSteps: [`Allowed: ${[...KNOWN].join(' <value>, ')} <value>`] });
    }
  }
}

function readIds(file: string): Set<string> {
  const text = fs.readFileSync(file, 'utf8').trim();
  const list = text.startsWith('[') ? (JSON.parse(text) as unknown[]) : text.split(/\r?\n/);
  const ids = new Set(list.map(v => String(v).trim()).filter(v => v !== ''));
  if (ids.size === 0) {
    throw new ActionableError({ goal: 'Load the published taxonomy ids', problem: 'The ids file is empty', location: 'communityPublicAdditionsPlanCli', nextSteps: ['Pass the ids of the environment\'s published taxonomy'] });
  }
  return ids;
}

async function main(): Promise<void> {
  assertKnown(process.argv);
  const { arg, need } = makeArgs(process.argv);
  const out = arg('out');
  if (out && insideAGitRepo(path.dirname(path.resolve(out)))) {
    throw new ActionableError({ goal: 'Write the dry-run rows', problem: '--out is inside a git repository', location: 'communityPublicAdditionsPlanCli', nextSteps: ['Choose a path outside every repo'] });
  }
  const published = readIds(need('published-ids-file'));
  const backend = new AzureBlobBackend({
    accountUrl: need('account-url'),
    userContentContainer: arg('user-content-container') ?? userContentContainer(),
    communityContainer: arg('community-container') ?? 'community',
  });
  const plan = await planPublicAdditionsBackfill(backend, published);
  if (out) fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), ...plan }, null, 2), 'utf8');
  const idsByStatus: Record<string, string[]> = {};
  for (const it of plan.items) (idsByStatus[it.status] ??= []).push(it.id);
  console.log(JSON.stringify({ counts: plan.counts, unreadableSubmissions: plan.unreadableSubmissions, idsByStatus }, null, 2));
}

main().catch((err) => {
  console.error(`communityPublicAdditionsPlan failed: ${(err as Error)?.name ?? 'Error'}`); // class only: a storage error can carry a blob name
  process.exit(1);
});
