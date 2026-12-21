// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2664 (t/2653 step 2): the question-links re-projection CLI. A data mutation: read /data-mutation first. The logic is in communityQuestionLinksReprojection.ts and dataMutationCore.ts
 * (unit-tested, no I/O); this file wires the community container and the files. NO model call: it makes none and needs no key.
 *
 * The DRY RUN reads the published items (`community/debates/debate-*.json`) and the submission files (`community/_submissions/sub-*.json`: it lists the NAMES, reads each file once and
 * keeps a digest only of an approved debate submission whose originalId is one of the items'; every other submission is dropped at once, see buildSourceIndex). It writes nothing to
 * Azure and prints counts and the plan hash only. APPLY writes exactly the signed plan (If-Match), on the TL's go on the plan hash; ROLLBACK restores what apply wrote.
 *
 *   DRY RUN:   tsx src/server/storage/communityQuestionLinksReprojectionCli.ts dry-run --out-dir <private dir>
 *   APPLY:     tsx ... apply --out-dir <dir> --backup-dir <private dir> --go <ref> --expect-sha256 <plan hash> --expect-frozen-sha256 <frozen record file hash> \
 *                  --expect-exclude-sha256 <hash> [--exclude-key-sha256 <hex>]... [--only <hex>]...
 *   ROLLBACK:  tsx ... rollback --out-dir <dir> --backup-dir <dir> --go <ref>
 *
 * The container is `community` (AZURE_COMMUNITY_CONTAINER overrides it for staging) under the signed-in `az` identity: the dry run needs a Reader grant on it; apply and rollback
 * a scoped contributor grant for the window (DeployAzure). Files in --out-dir (outside every repo): plan-qlinks.json (PRIVATE: it holds the planned link ids) and frozen-qlinks.json
 * (hashes only). Post only the printed counts and hashes, never the plan file.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContainerClient } from '@azure/storage-blob';
import { BlobServiceClient } from '@azure/storage-blob';
import { AzureCliCredential } from '@azure/identity';
import { communityContainer } from './communityContainer.js';
import { assertPrivateOutDir, assertExcludeHash } from './debateTitleBackfillGuards.js';
import { BackupDir, rollback, sha256, planHashOf, writeFrozenRecord } from './dataMutationCore.js';
import { parseArgs, communityStore, withRunLock, need, type Store } from './leadImageBackfillCli.js';
import { dryRun, apply, summaryLines, buildSourceIndex, digestSource, type LinksPlan } from './communityQuestionLinksReprojection.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { reportFatal } from './chatTitleBackfillCli.js';

export { reportFatal };

const TICKET = 't/2664';
const ACCOUNT_URL = 'https://staitriadkvwl3nywge4iw.blob.core.windows.net';
const SUBMISSIONS_PREFIX = 'community/_submissions/';
const PLAN_FILE = 'plan-qlinks.json';
const FROZEN_FILE = 'frozen-qlinks.json';

function stop(problem: string, nextSteps: string[] = ['Read the message, fix the cause and rerun; nothing was written']): never {
  throw new ActionableError({ goal: 'Re-project question links onto published community debates', problem, location: 'server/storage/communityQuestionLinksReprojectionCli.ts', nextSteps });
}

const SPECS = {
  'dry-run': { 'out-dir': {} },
  apply: {
    'out-dir': {}, 'backup-dir': {}, go: {}, 'expect-sha256': {}, 'expect-frozen-sha256': {}, 'expect-exclude-sha256': {},
    'exclude-key-sha256': { multi: true }, only: { multi: true },
  },
  rollback: { 'out-dir': {}, 'backup-dir': {}, go: {} },
} as const;

/** The submission files, read-only: `sub-*.json` directly under the prefix, one download each. The caller keeps only what it needs. */
export async function* submissionFiles(container: ContainerClient): AsyncIterable<{ key: string; raw: string }> {
  for await (const b of container.listBlobsFlat({ prefix: SUBMISSIONS_PREFIX })) {
    const rest = b.name.slice(SUBMISSIONS_PREFIX.length);
    if (rest.includes('/') || !/^sub-.+\.json$/.test(rest)) continue;
    const dl = await container.getBlobClient(b.name).download();
    const chunks: Buffer[] = [];
    for await (const c of dl.readableStreamBody as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
    yield { key: b.name, raw: Buffer.concat(chunks).toString('utf8') };
  }
}

function writePlanFiles(outDir: string, plan: LinksPlan): { frozenSha256: string } {
  const planText = JSON.stringify(plan, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, PLAN_FILE), planText, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const f = writeFrozenRecord(outDir, FROZEN_FILE, {
    tool: 'communityQuestionLinksReprojection', ticket: TICKET, store: plan.store, planSha256: plan.planSha256, planFileSha256: sha256(planText),
    writes: plan.entries.length, counts: plan.skipCounts, aiCalls: 0, aiSpendUsd: 0,
  }, plan.entries.map(e => e.keySha256).sort());
  return { frozenSha256: f.sha256 };
}

async function runDryRun(a: Record<string, string[]>, store: Store, container: ContainerClient): Promise<void> {
  const outDir = assertPrivateOutDir(need(a, 'out-dir', 'outside every repo'));
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  if (fs.readdirSync(outDir).length > 0) stop(`--out-dir ${outDir} already holds a plan: use a fresh directory for a fresh dry run`);
  const plan = await dryRun({ files: store.list(), loadSources: (wanted) => buildSourceIndex(submissionFiles(container), wanted, digestSource), ticket: TICKET, store: 'prod' });
  const { frozenSha256 } = writePlanFiles(outDir, plan);
  for (const l of summaryLines(plan)) console.log(l);
  console.log(`frozen record sha256 ${frozenSha256}`);
}

function readPlan(outDir: string): { plan: LinksPlan; frozen: { planSha256: string; planFileSha256: string }; frozenFileSha256: string } {
  const planText = fs.readFileSync(path.join(outDir, PLAN_FILE), 'utf8');
  const frozenText = fs.readFileSync(path.join(outDir, FROZEN_FILE), 'utf8');
  const plan = JSON.parse(planText) as LinksPlan;
  const frozen = (JSON.parse(frozenText) as { header: { planSha256: string; planFileSha256: string } }).header;
  if (sha256(planText) !== frozen.planFileSha256 || planHashOf(plan.entries) !== frozen.planSha256 || plan.planSha256 !== frozen.planSha256) stop('the plan file does not match the frozen record (hash mismatch): refusing to write');
  return { plan, frozen, frozenFileSha256: sha256(frozenText) };
}

async function runApply(a: Record<string, string[]>, store: Store): Promise<void> {
  const outDir = assertPrivateOutDir(need(a, 'out-dir', 'the dry run\'s out-dir'));
  const backupDir = assertPrivateOutDir(need(a, 'backup-dir', 'private, outside repos and the temp dirs'));
  const go = need(a, 'go', 'the ticket comment ref of the hash-bound go');
  const expectSha = need(a, 'expect-sha256', 'the plan sha256 named in the hash-bound go');
  const expectFrozen = need(a, 'expect-frozen-sha256', 'the sha256 of the frozen record FILE the go names');
  const exclude = a['exclude-key-sha256'] ?? [];
  assertExcludeHash(need(a, 'expect-exclude-sha256', 'the sha256 of the sorted, LF-joined excluded key hashes; for none, the sha256 of the empty string'), exclude);
  const only = a.only;
  const { plan, frozen, frozenFileSha256 } = readPlan(outDir);
  if (frozenFileSha256 !== expectFrozen) stop('--expect-frozen-sha256 does not equal the sha256 of the frozen record file in the out-dir: the go was bound to a different record', ['Use the frozen record hash named in the go; nothing was written']);
  console.log(`apply: plan ${frozen.planSha256}, frozen file ${frozenFileSha256}, go ${go}, ${only ? `ONLY ${only.length} entr${only.length === 1 ? 'y' : 'ies'} (canary)` : `writes ${plan.entries.length - exclude.length}`}`);
  const r = await withRunLock(backupDir, () => apply({
    plan, expectSha256: expectSha, frozenSha256: frozen.planSha256, go, exclude, ...(only ? { only } : {}), files: store.list(),
    write: (k, e, n) => store.write(k, e, n), backups: new BackupDir(backupDir),
  }));
  console.log(`written ${r.written}, already done ${r.alreadyDone}, excluded ${r.excluded.length}, conflicts ${r.conflicts.length}, changed since plan ${r.changedSincePlan.length}, missing ${r.missing.length}`);
  if (r.conflicts.length || r.changedSincePlan.length || r.missing.length) {
    console.log(`conflict keys: ${r.conflicts.join(',')}; changed: ${r.changedSincePlan.join(',')}; missing: ${r.missing.join(',')}`);
    for (const f of r.failures) console.log(`failed ${f.keySha256}: ${f.reason}`);
  }
}

async function runRollback(a: Record<string, string[]>, store: Store): Promise<void> {
  assertPrivateOutDir(need(a, 'out-dir', 'the dry run\'s out-dir'));
  const backupDir = assertPrivateOutDir(need(a, 'backup-dir', 'the apply\'s backup dir'));
  const go = need(a, 'go', 'the ticket comment ref of the go for a rollback');
  console.log(`rollback: go ${go}`);
  const r = await withRunLock(backupDir, () => rollback({ backups: new BackupDir(backupDir), files: store.list(), write: (k, e, n) => store.write(k, e, n) }));
  console.log(`restored ${r.restored}, changed since apply (left alone) ${r.changedSinceApply.length}, conflicts ${r.conflicts.length}, missing ${r.missing.length}`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd !== 'dry-run' && cmd !== 'apply' && cmd !== 'rollback') stop('usage: communityQuestionLinksReprojectionCli.ts dry-run|apply|rollback --out-dir <dir> ...');
  const a = parseArgs(argv, SPECS[cmd]); // before the container is opened: a bad command line reads and writes nothing
  const container = new BlobServiceClient(ACCOUNT_URL, new AzureCliCredential()).getContainerClient(communityContainer());
  const store = communityStore(container);
  if (cmd === 'dry-run') await runDryRun(a, store, container);
  else if (cmd === 'apply') await runApply(a, store);
  else await runRollback(a, store);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err: unknown) => reportFatal(err)); // only an ActionableError's message prints; anything else prints its class and HTTP status (Security p/228#97)
