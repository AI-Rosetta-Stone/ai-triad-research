// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1838 step 2 (PI D-121): freeze, apply, roll back and recount the public additions of the published community debates
 * (communityPublicAdditionsApply.ts). `freeze` and `recount` are READ-ONLY. `apply` (unless --dry-run) and `rollback` (unless --dry-run)
 * WRITE community blobs: only on the Tech Lead's hash-bound go for that environment (the go names the frozen record's sha256).
 *

 *   freeze   --account-url URL --published-ids-file IDS [--published-ids-source LABEL] [--only-ids-file IDS | --except-ids-file IDS] --out FROZEN.json          prints the go hash (sha256 of FROZEN.json)
 *   apply    --account-url URL --published-ids-file IDS --frozen FROZEN.json --go-hash H --prior-dir D --confirm ACCT/CONTAINER [--dry-run]
 *   rollback --account-url URL --prior-dir D --confirm ACCT/CONTAINER [--dry-run]
 *   recount  --account-url URL --published-ids-file IDS --frozen FROZEN.json        every frozen id should be already_complete after an apply
 * All take [--community-container community] [--user-content-container user-content]. Files (FROZEN.json, D) must be OUTSIDE every git repo.
 * stdout is counts and community ids only. Exit 2 when an apply stopped or a rollback left an item unrestored.
 */

import fs from 'fs';
import path from 'path';
import { AzureBlobBackend } from '../storage/azureBlobBackend.js';
import { userContentContainer } from '../storage/userContentContainer.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { makeArgs } from './communityCleanupCliArgs.js';
import { assertConfirmed, insideAGitRepo } from './communityGlossaryApplyRun.js';
import { assertKnownFlags, readPublishedIds } from './communityPublicAdditionsCliArgs.js';
import { applyPublicAdditions, freezePublicAdditions, recountPublicAdditions, rollbackPublicAdditions, sha256, type FrozenRecord } from './communityPublicAdditionsApply.js';

const CONTAINERS = ['community-container', 'user-content-container'];
const FLAGS: Record<string, { values: string[]; bools: string[] }> = {
  freeze: { values: ['account-url', 'published-ids-file', 'published-ids-source', 'only-ids-file', 'except-ids-file', 'out', ...CONTAINERS], bools: [] },
  apply: { values: ['account-url', 'published-ids-file', 'frozen', 'go-hash', 'prior-dir', 'confirm', ...CONTAINERS], bools: ['dry-run'] },
  rollback: { values: ['account-url', 'prior-dir', 'confirm', ...CONTAINERS], bools: ['dry-run'] },
  recount: { values: ['account-url', 'published-ids-file', 'frozen', ...CONTAINERS], bools: [] },
};

function outsideRepo(p: string, what: string): string {
  const abs = path.resolve(p);
  if (insideAGitRepo(fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? abs : path.dirname(abs))) {
    throw new ActionableError({ goal: `Use ${what}`, problem: `${what} is inside a git repository`, location: 'communityPublicAdditionsApplyCli', nextSteps: ['Choose a path outside every repo'] });
  }
  return abs;
}

/** An ids file (JSON array or one id per line) for the freeze filters; undefined when the flag is absent. */
function idsFrom(file: string | undefined): Set<string> | undefined {
  return file === undefined ? undefined : readPublishedIds(file);
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  const flags = FLAGS[mode ?? ''];
  if (!flags) {
    throw new ActionableError({ goal: 'Run the public-additions backfill', problem: `Unknown mode "${mode ?? ''}"`, location: 'communityPublicAdditionsApplyCli', nextSteps: ['Run: freeze|apply|rollback|recount --account-url URL ...'] });
  }
  assertKnownFlags(process.argv, flags.values, flags.bools);
  const { arg, need } = makeArgs(process.argv);
  const communityContainer = arg('community-container') ?? 'community';
  const backend = new AzureBlobBackend({ accountUrl: need('account-url'), userContentContainer: arg('user-content-container') ?? userContentContainer(), communityContainer });
  const dryRun = process.argv.includes('--dry-run');
  if (mode === 'rollback') {
    if (!dryRun) assertConfirmed(need('account-url'), communityContainer, arg('confirm'));
    const r = await rollbackPublicAdditions(backend, { priorDir: outsideRepo(need('prior-dir'), '--prior-dir'), dryRun });
    console.log(JSON.stringify({ counts: r.counts, ids: r.ids }, null, 2));
    process.exitCode = r.failed ? 2 : 0;
    return;
  }
  const published = readPublishedIds(need('published-ids-file'));
  if (mode === 'freeze') {
    const { record, excluded } = await freezePublicAdditions(backend, published, arg('published-ids-source'), { only: idsFrom(arg('only-ids-file')), except: idsFrom(arg('except-ids-file')) });
    const text = JSON.stringify(record, null, 2);
    fs.writeFileSync(outsideRepo(need('out'), '--out'), text, 'utf8');
    console.log(JSON.stringify({ frozen: record.items.length, goHash: sha256(text), excluded, ids: record.items.map(i => i.id) }, null, 2));
    return;
  }
  const frozenText = fs.readFileSync(outsideRepo(need('frozen'), '--frozen'), 'utf8');
  if (mode === 'recount') {
    console.log(JSON.stringify(await recountPublicAdditions(backend, JSON.parse(frozenText) as FrozenRecord, published), null, 2));
    return;
  }
  if (!dryRun) assertConfirmed(need('account-url'), communityContainer, arg('confirm')); // apply WRITES
  const s = await applyPublicAdditions(backend, { frozenText, goHash: need('go-hash'), published, priorDir: outsideRepo(need('prior-dir'), '--prior-dir'), dryRun });
  console.log(JSON.stringify({ counts: s.counts, ids: s.ids, stopped: s.stopped }, null, 2));
  process.exitCode = s.stopped ? 2 : 0;
}

main().catch((err) => {
  console.error(`communityPublicAdditionsApply failed: ${(err as Error)?.name ?? 'Error'} ${(err instanceof ActionableError ? err.message : '').slice(0, 200)}`.trim()); // class (and our own ActionableError text) only: a storage error can carry a blob name
  process.exit(1);
});
