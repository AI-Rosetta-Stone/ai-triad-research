// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2244: the lead-image backfill CLI. A data mutation: read /data-mutation first. The logic is in leadImageBackfill.ts and dataMutationCore.ts
 * (unit-tested, no I/O); this file only wires the community container, the guarded fetch and the files. It makes NO AI call and needs no AI key.
 *
 *   DRY RUN (no write; searches Openverse and downloads images, keeps them in the out-dir):
 *     tsx src/server/storage/leadImageBackfillCli.ts dry-run --out-dir <private dir> [--limit N] [--pacing-ms 3000]
 *   APPLY (writes exactly the signed plan; no search, no AI):
 *     tsx src/server/storage/leadImageBackfillCli.ts apply --out-dir <dir> --backup-dir <private dir> --go <ref> --expect-sha256 <plan hash> \
 *         --expect-exclude-sha256 <hash> [--exclude-key-sha256 <hex>]...
 *   ROLLBACK (restores each item that still equals what apply wrote; removes its image):
 *     tsx src/server/storage/leadImageBackfillCli.ts rollback --out-dir <dir> --backup-dir <dir> --go <ref>
 *
 * The container is `community` (AZURE_COMMUNITY_CONTAINER overrides it for staging) under the signed-in `az` identity: the dry run needs a Reader grant on it,
 * apply and rollback a scoped contributor grant for the window (DeployAzure). Files in --out-dir (outside every repo): plan-images.json, frozen-images.json
 * (hashes only, safe for the data repo's data-mutations folder) and images/<sha256> (the picked bytes the plan binds).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlobServiceClient, type ContainerClient } from '@azure/storage-blob';
import { AzureCliCredential } from '@azure/identity';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { pickAndStoreLeadImage } from '../../../../lib/debate/leadImagePick.js';
import { fetchUrlForPromptBinary } from '../../../../lib/url-fetch/fetchUrlForPrompt.js';
import { leadImageFetchOver } from '../leadImageTrigger.js';
import { communityContainer } from './communityContainer.js';
import { writeLeadImage } from './leadImageStore.js';
import { assertPrivateOutDir, parseExcludeKeys, assertExcludeHash } from './debateTitleBackfillGuards.js';
import { SpendMeter } from './debateTitleBackfill.js';
import { BackupDir, rollback, sha256, planHashOf, writeFrozenRecord } from './dataMutationCore.js';
import {
  dryRun, apply, summaryLines, communityIdOfKey, uploadOrAcceptOrphan,
  type ImagePlan, type ImagePlanEntry, type PickOutcome,
} from './leadImageBackfill.js';

const TICKET = 't/2244';
const ACCOUNT_URL = 'https://staitriadkvwl3nywge4iw.blob.core.windows.net';
const COMMUNITY_DEBATES = 'community/debates';
/** The image share of the one $1.00 for both backfills (D-183 (a)). The tool makes no AI call, so it expects $0.00 of this. */
const AI_SHARE_CAP_USD = 0.4;

function stop(problem: string, nextSteps: string[] = ['Read the message, fix the cause and rerun; nothing was written']): never {
  throw new ActionableError({ goal: 'Backfill community lead images', problem, location: 'server/storage/leadImageBackfillCli.ts', nextSteps });
}
function arg(name: string, argv: string[]): string | undefined { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; }

// ── The community container ──

interface FileRec { key: string; raw: string }
interface Store { list(): AsyncIterable<FileRec>; write(key: string, expectedRaw: string, next: string): Promise<boolean> }

/** The published debate items only: debate-<id>.json (not the -glossary files, not the .lead.<ext> images, not _index.json). */
const isItem = (name: string): boolean => communityIdOfKey(name) !== null;

function communityStore(container: ContainerClient): Store {
  const etags = new Map<string, string>();
  return {
    async *list() {
      for await (const b of container.listBlobsFlat({ prefix: `${COMMUNITY_DEBATES}/` })) {
        if (!isItem(b.name)) continue;
        const dl = await container.getBlobClient(b.name).download();
        const chunks: Buffer[] = [];
        for await (const c of dl.readableStreamBody as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
        if (dl.etag) etags.set(b.name, dl.etag);
        yield { key: b.name, raw: Buffer.concat(chunks).toString('utf8') };
      }
    },
    async write(key, _expectedRaw, next) {
      const etag = etags.get(key);
      if (!etag) return false;
      try {
        const buf = Buffer.from(next, 'utf8');
        await container.getBlockBlobClient(key).upload(buf, buf.byteLength, { conditions: { ifMatch: etag }, blobHTTPHeaders: { blobContentType: 'application/json' } });
        return true;
      } catch (err) {
        // telemetry — silent by design: a 412 is the expected conflict outcome, counted and listed by apply
        if ((err as { statusCode?: number }).statusCode === 412) return false;
        throw err;
      }
    },
  };
}

/** The image upload and delete beside the items. A content type from the plan's own record; the key rule is writeLeadImage's. */
function imageIo(container: ContainerClient) {
  const backend = {
    async writeBinaryFile(p: string, buf: Buffer): Promise<void> {
      const type = p.endsWith('.png') ? 'image/png' : p.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      const client = container.getBlockBlobClient(p);
      const how = await uploadOrAcceptOrphan(
        () => client.uploadData(buf, { blobHTTPHeaders: { blobContentType: type }, conditions: { ifNoneMatch: '*' } }).then(() => undefined),
        async () => new Uint8Array(await client.downloadToBuffer()), buf,
      );
      if (how === 'orphan_accepted') console.log(`image ${path.basename(p)} already present with the planned bytes (an earlier run's orphan): accepted`);
    },
  };
  return {
    put: async (e: ImagePlanEntry, bytes: Uint8Array): Promise<void> => {
      const r = await writeLeadImage(backend, COMMUNITY_DEBATES, { debateId: e.communityId, bytes, contentType: e.leadImage.content_type, width: e.leadImage.width, height: e.leadImage.height });
      if (r.blob_key !== e.leadImage.blob_key) stop('the stored image key differs from the planned one');
    },
    remove: async (blobKey: string): Promise<void> => { await container.getBlobClient(`${COMMUNITY_DEBATES}/${blobKey}`).deleteIfExists(); },
  };
}

// ── Out-dir files ──

const PLAN_FILE = 'plan-images.json';
const FROZEN_FILE = 'frozen-images.json';
const imagePath = (outDir: string, sha: string): string => path.join(outDir, 'images', sha);

/** Dry-run artefacts: the plan, the frozen record and the kept images. Refuses a non-empty out-dir (never two signed plans in flight). */
function writePlanFiles(outDir: string, plan: ImagePlan, aiCapUsd: number): { frozenSha256: string } {
  const planText = JSON.stringify(plan, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, PLAN_FILE), planText, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const f = writeFrozenRecord(outDir, FROZEN_FILE, {
    tool: 'leadImageBackfill', ticket: TICKET, store: plan.store, planSha256: plan.planSha256, planFileSha256: sha256(planText),
    writes: plan.entries.length, counts: plan.counts, aiCalls: plan.aiCalls, aiSpendUsd: plan.aiSpendUsd,
  }, plan.entries.map(e => e.keySha256).sort());
  void aiCapUsd;
  return { frozenSha256: f.sha256 };
}

// ── The pick (one search plus up to a few downloads; never a model) ──

function makePick(): (input: { debateId: string; title: string }) => Promise<PickOutcome> {
  const fetch = leadImageFetchOver(fetchUrlForPromptBinary as never);
  return async (input) => {
    let captured: Uint8Array | undefined;
    const res = await pickAndStoreLeadImage({
      fetch,
      store: { write: async (_key, bytes) => { captured = bytes; } }, // the dry run keeps the bytes; nothing is stored
      warn: () => { /* the plan lists every debate without an image, with its outcome */ },
    }, input);
    return captured ? { ...res, bytes: captured } : res;
  };
}

// ── Commands ──

async function runDryRun(argv: string[], store: Store): Promise<void> {
  const outDir = assertPrivateOutDir(arg('out-dir', argv) ?? stop('--out-dir is required (outside every repo)'));
  fs.mkdirSync(path.join(outDir, 'images'), { recursive: true, mode: 0o700 });
  if (fs.readdirSync(outDir).some(n => n !== 'images') || fs.readdirSync(path.join(outDir, 'images')).length > 0) stop(`--out-dir ${outDir} already holds a plan or images: use a fresh directory for a fresh dry run`);
  const limit = arg('limit', argv);
  const pacing = Number(arg('pacing-ms', argv) ?? '3000');
  if (!Number.isFinite(pacing) || pacing < 0) stop('--pacing-ms must be a number of milliseconds');
  const meter = new SpendMeter(AI_SHARE_CAP_USD, { inputPer1M: 0, outputPer1M: 0 }); // never recorded: the mutation makes no call
  const plan = await dryRun({
    files: store.list(), pick: makePick(), meter, ticket: TICKET, store: 'prod',
    saveImage: (sha, bytes) => { fs.writeFileSync(imagePath(outDir, sha), bytes, { flag: 'wx', mode: 0o600 }); },
    sleep: ms => new Promise<void>(r => setTimeout(r, ms)), pacingMs: pacing,
    ...(limit !== undefined ? { limit: Number(limit) } : {}),
  });
  const { frozenSha256 } = writePlanFiles(outDir, plan, AI_SHARE_CAP_USD);
  for (const l of summaryLines(plan, meter)) console.log(l);
  console.log(`frozen record sha256 ${frozenSha256}`);
}

/** Every value of --only (repeatable). A flag with no value, or a flag as its value, is refused: a dropped --only would apply EVERY entry. Undefined when the flag is absent. */
export function parseOnlyKeys(argv: readonly string[]): string[] | undefined {
  const out: string[] = [];
  argv.forEach((a, i) => {
    if (a !== '--only') return;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) stop('--only needs a full key hash after it', ['Pass --only <64-hex key hash> for each entry to apply alone; nothing was written']);
    out.push(v);
  });
  return out.length > 0 ? out : undefined;
}

function readPlan(outDir: string): { plan: ImagePlan; frozen: { planSha256: string; planFileSha256: string }; frozenFileSha256: string } {
  const planText = fs.readFileSync(path.join(outDir, PLAN_FILE), 'utf8');
  const frozenText = fs.readFileSync(path.join(outDir, FROZEN_FILE), 'utf8');
  const plan = JSON.parse(planText) as ImagePlan;
  const frozen = (JSON.parse(frozenText) as { header: { planSha256: string; planFileSha256: string } }).header;
  if (sha256(planText) !== frozen.planFileSha256 || planHashOf(plan.entries) !== frozen.planSha256 || plan.planSha256 !== frozen.planSha256) stop('the plan file does not match the frozen record (hash mismatch): refusing to write');
  return { plan, frozen, frozenFileSha256: sha256(frozenText) };
}

async function runApply(argv: string[], store: Store, container: ContainerClient): Promise<void> {
  const outDir = assertPrivateOutDir(arg('out-dir', argv) ?? stop('--out-dir is required'));
  const backupDir = assertPrivateOutDir(arg('backup-dir', argv) ?? stop('--backup-dir is required (private, outside repos and the temp dirs)'));
  const go = arg('go', argv) ?? stop('--go <ticket comment ref of the hash-bound go> is required');
  const expectSha = arg('expect-sha256', argv) ?? stop('--expect-sha256 <the plan sha256 named in the hash-bound go> is required');
  const exclude = parseExcludeKeys(argv);
  assertExcludeHash(arg('expect-exclude-sha256', argv) ?? stop('--expect-exclude-sha256 is required (the sha256 of the sorted, LF-joined excluded key hashes; for none, the sha256 of the empty string)'), exclude);
  const only = parseOnlyKeys(argv);
  const { plan, frozen } = readPlan(outDir);
  const io = imageIo(container);
  console.log(`apply: plan ${frozen.planSha256}, go ${go}, ${only ? `ONLY ${only.length} entr${only.length === 1 ? 'y' : 'ies'} (canary)` : `writes ${plan.entries.length - exclude.length}`}`);
  const meter = new SpendMeter(AI_SHARE_CAP_USD, { inputPer1M: 0, outputPer1M: 0 });
  const r = await apply({
    plan, expectSha256: expectSha, frozenSha256: frozen.planSha256, go, exclude, ...(only ? { only } : {}), files: store.list(), write: (k, e, n) => store.write(k, e, n),
    backups: new BackupDir(backupDir), meter,
    loadImage: sha => { const p = imagePath(outDir, sha); return fs.existsSync(p) ? new Uint8Array(fs.readFileSync(p)) : null; },
    putImage: io.put, deleteImage: io.remove,
  });
  console.log(`written ${r.written}, already done ${r.alreadyDone}, excluded ${r.excluded.length}, conflicts ${r.conflicts.length}, changed since plan ${r.changedSincePlan.length}, missing ${r.missing.length}, orphan images ${r.orphans.length}`);
  if (r.conflicts.length || r.changedSincePlan.length || r.missing.length || r.orphans.length) {
    console.log(`conflict keys: ${r.conflicts.join(',')}; changed: ${r.changedSincePlan.join(',')}; missing: ${r.missing.join(',')}; orphans: ${r.orphans.join(',')}`);
  }
}

async function runRollback(argv: string[], store: Store, container: ContainerClient): Promise<void> {
  const outDir = assertPrivateOutDir(arg('out-dir', argv) ?? stop('--out-dir is required'));
  const backupDir = assertPrivateOutDir(arg('backup-dir', argv) ?? stop('--backup-dir is required'));
  const go = arg('go', argv) ?? stop('--go <ref> is required for a rollback');
  const { plan } = readPlan(outDir);
  const blobKeyOf = new Map(plan.entries.map(e => [e.keySha256, e.leadImage.blob_key]));
  const io = imageIo(container);
  console.log(`rollback: go ${go}`);
  const r = await rollback({
    backups: new BackupDir(backupDir), files: store.list(), write: (k, e, n) => store.write(k, e, n),
    afterRestore: async keySha => { const bk = blobKeyOf.get(keySha); if (bk) await io.remove(bk); },
  });
  console.log(`restored ${r.restored}, changed since apply (left alone) ${r.changedSinceApply.length}, conflicts ${r.conflicts.length}, missing ${r.missing.length}`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd !== 'dry-run' && cmd !== 'apply' && cmd !== 'rollback') stop('usage: leadImageBackfillCli.ts dry-run|apply|rollback --out-dir <dir> ...');
  const container = new BlobServiceClient(ACCOUNT_URL, new AzureCliCredential()).getContainerClient(communityContainer());
  const store = communityStore(container);
  if (cmd === 'dry-run') await runDryRun(argv, store);
  else if (cmd === 'apply') await runApply(argv, store, container);
  else await runRollback(argv, store, container);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err: unknown) => { console.error(err instanceof Error ? err.message.split('\n').slice(0, 8).join('\n') : String(err)); process.exit(1); });
