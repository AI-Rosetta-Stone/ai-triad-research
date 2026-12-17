// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2244: the lead-image backfill CLI. A data mutation: read /data-mutation first. The logic is in leadImageBackfill.ts and dataMutationCore.ts
 * (unit-tested, no I/O); this file only wires the community container, the guarded fetch, the phrase model and the files. The DRY RUN may make one tiny,
 * counted model call per debate the title cascade finds nothing for (PI D-188), under D-183's $0.40 image share: the key comes from GEMINI_API_KEY (never printed),
 * the meter stops the run before a call that would pass the cap, and without a key the phrase path is simply off. APPLY makes no AI call and asserts it.
 * Every argument is checked against a fixed list: an unknown flag, `--only=<hash>`, a mis-cased flag or a stray word stops the run before anything is read or written.
 *
 *   DRY RUN (no write to Azure; searches Openverse and downloads images, keeps them in the out-dir):
 *     tsx src/server/storage/leadImageBackfillCli.ts dry-run --out-dir <private dir> [--limit N] [--pacing-ms 3000]
 *   APPLY (writes exactly the signed plan; no search, no AI):
 *     tsx src/server/storage/leadImageBackfillCli.ts apply --out-dir <dir> --backup-dir <private dir> --go <ref> --expect-sha256 <plan hash> \
 *         --expect-frozen-sha256 <frozen record file hash> --expect-exclude-sha256 <hash> [--exclude-key-sha256 <hex>]... [--only <hex>]...
 *   ROLLBACK (restores each item that still equals what apply wrote; removes its image):
 *     tsx src/server/storage/leadImageBackfillCli.ts rollback --out-dir <dir> --backup-dir <dir> --go <ref>
 *
 * The container is `community` (AZURE_COMMUNITY_CONTAINER overrides it for staging) under the signed-in `az` identity: the dry run needs a Reader grant on it,
 * apply and rollback a scoped contributor grant for the window (DeployAzure). Files in --out-dir (outside every repo): plan-images.json, frozen-images.json
 * (hashes only, read-only, safe for the data repo's data-mutations folder), titles-images.json (the targets' published titles, for measuring the pick; private) and
 * images/<sha256> (the picked bytes the plan binds). Apply takes a lock file in the backup dir so two runs cannot overlap.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlobServiceClient, type ContainerClient } from '@azure/storage-blob';
import { AzureCliCredential } from '@azure/identity';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { pickLeadImageWithPhrases } from '../../../../lib/debate/leadImagePickWithPhrases.js';
import { pickAndStoreLeadImage } from '../../../../lib/debate/leadImagePick.js';
import { LEAD_IMAGE_QUERY_USAGE_ID } from '../../../../lib/debate/leadImagePhrases.js';
import { callProvider } from '../../../../lib/ai-client/client.js';
import { loadModelRegistry, resolveModel } from '../../../../lib/ai-client/registry.js';
import { fetchUrlForPromptBinary } from '../../../../lib/url-fetch/fetchUrlForPrompt.js';
import { leadImageFetchOver } from '../leadImageTrigger.js';
import { communityContainer } from './communityContainer.js';
import { log } from '../logger.js';
import { writeLeadImage } from './leadImageStore.js';
import { assertPrivateOutDir, assertExcludeHash } from './debateTitleBackfillGuards.js';
import { SpendMeter, type Price } from './debateTitleBackfill.js';
import { BackupDir, rollback, sha256, sha256Bytes, planHashOf, writeFrozenRecord, aiSpendLine, assertGoRef } from './dataMutationCore.js';
import {
  dryRun, apply, summaryLines, communityIdOfKey, uploadOrAcceptOrphan, classify, meteredGenerate, deleteImageIfPlanned, denyImagesByHash, parseDenyHashes, parseQueryOverrides,
  type ImagePlan, type ImagePlanEntry, type PickOutcome, type PhraseModel,
} from './leadImageBackfill.js';

const TICKET = 't/2244';
const ACCOUNT_URL = 'https://staitriadkvwl3nywge4iw.blob.core.windows.net';
const COMMUNITY_DEBATES = 'community/debates';
/** The image share of the one $1.00 for both backfills (D-183 (a)). The tool makes no AI call, so it expects $0.00 of this. */
const AI_SHARE_CAP_USD = 0.4;
/** The phrase call (PI D-188, usage id debate.lead-image-query): one flash-lite call, 256 tokens, 15 s, JSON; no fallback model. */
const PHRASE_MODEL = 'gemini-3.5-flash-lite';
const PHRASE_MAX_TOKENS = 256;
const PHRASE_TIMEOUT_MS = 15_000;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
/** The store's own content type for an item (what the community writers set). */
const ITEM_CONTENT_TYPE = 'application/json; charset=utf-8';

function stop(problem: string, nextSteps: string[] = ['Read the message, fix the cause and rerun; nothing was written']): never {
  throw new ActionableError({ goal: 'Backfill community lead images', problem, location: 'server/storage/leadImageBackfillCli.ts', nextSteps });
}

// ── Arguments: a fixed list per command ──

type ArgSpec = Record<string, { multi?: boolean }>;
const SPECS: Record<string, ArgSpec> = {
  'dry-run': { 'out-dir': {}, limit: {}, 'pacing-ms': {}, 'deny-image': { multi: true }, 'query-override': { multi: true } },
  apply: {
    'out-dir': {}, 'backup-dir': {}, go: {}, 'expect-sha256': {}, 'expect-frozen-sha256': {}, 'expect-exclude-sha256': {},
    'exclude-key-sha256': { multi: true }, only: { multi: true },
  },
  rollback: { 'out-dir': {}, 'backup-dir': {}, go: {} },
};

/**
 * Every token after the command must be `--<known flag>` followed by its value. An unknown or mis-cased flag, `--flag=value`, a stray word, a repeated single-value
 * flag or a flag with no value stops the run: a silently ignored `--only` would apply the whole plan (TL review of #7671).
 */
export function parseArgs(argv: readonly string[], spec: ArgSpec): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (let i = 1; i < argv.length; i += 2) {
    const tok = argv[i];
    const name = tok.startsWith('--') ? tok.slice(2) : '';
    if (!Object.prototype.hasOwnProperty.call(spec, name)) stop(`unknown argument "${tok.slice(0, 40)}": use only ${Object.keys(spec).map(k => `--${k}`).join(', ')}, each followed by its value (--flag=value is not accepted)`, ['Fix the command line; nothing was read or written']);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) stop(`--${name} needs a value after it`, ['Fix the command line; nothing was read or written']);
    if (out[name] !== undefined && !spec[name].multi) stop(`--${name} was given twice`, ['Fix the command line; nothing was read or written']);
    (out[name] ??= []).push(v);
  }
  return out;
}
export const COMMAND_SPECS = SPECS;

export const one = (a: Record<string, string[]>, name: string): string | undefined => a[name]?.[0];
export const need = (a: Record<string, string[]>, name: string, help: string): string => one(a, name) ?? stop(`--${name} is required (${help})`);

// ── The community container ──

export interface FileRec { key: string; raw: string }
export interface Store { list(): AsyncIterable<FileRec>; write(key: string, expectedRaw: string, next: string): Promise<boolean> }

/** The published debate items only, as DIRECT children of community/debates/: debate-<id>.json (not -glossary files, .lead.<ext> images, _index.json or a nested path). */
export const isItem = (name: string): boolean => name.startsWith(`${COMMUNITY_DEBATES}/`) && !name.slice(COMMUNITY_DEBATES.length + 1).includes('/') && communityIdOfKey(name) !== null;

export function communityStore(container: ContainerClient): Store {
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
        await container.getBlockBlobClient(key).upload(buf, buf.byteLength, { conditions: { ifMatch: etag }, blobHTTPHeaders: { blobContentType: ITEM_CONTENT_TYPE } });
        return true;
      } catch (err) {
        // telemetry — silent by design: a 412 is the expected conflict outcome (counted and listed by apply); any other error is rethrown and apply lists it with its reason
        if ((err as { statusCode?: number }).statusCode === 412) return false;
        throw err;
      }
    },
  };
}

/** The image upload and delete beside the items. The key rule is writeLeadImage's; the upload never overwrites; a delete is conditional on the version this run wrote. */
function imageIo(container: ContainerClient) {
  let last: { how: 'uploaded' | 'orphan_accepted'; etag?: string } = { how: 'uploaded' };
  const backend = {
    async writeBinaryFile(p: string, buf: Buffer): Promise<void> {
      const type = p.endsWith('.png') ? 'image/png' : p.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      const client = container.getBlockBlobClient(p);
      last = await uploadOrAcceptOrphan(
        async () => ({ etag: (await client.uploadData(buf, { blobHTTPHeaders: { blobContentType: type }, conditions: { ifNoneMatch: '*' } })).etag }),
        async () => new Uint8Array(await client.downloadToBuffer()), buf,
      );
      if (last.how === 'orphan_accepted') console.log(`image ${path.basename(p)} already present with the planned bytes (an earlier run's orphan): accepted, not ours to delete`);
    },
  };
  return {
    put: async (e: ImagePlanEntry, bytes: Uint8Array): Promise<{ how: 'uploaded' | 'orphan_accepted'; etag?: string }> => {
      const r = await writeLeadImage(backend, COMMUNITY_DEBATES, { debateId: e.communityId, bytes, contentType: e.leadImage.content_type, width: e.leadImage.width, height: e.leadImage.height });
      if (r.blob_key !== e.leadImage.blob_key) stop('the stored image key differs from the planned one');
      return last;
    },
    /** With an etag: delete only if the blob is still the version this run uploaded (a 412 means another run changed it: not deleted, listed as an orphan). */
    remove: async (blobKey: string, etag?: string): Promise<void> => {
      await container.getBlobClient(`${COMMUNITY_DEBATES}/${blobKey}`).deleteIfExists(etag ? { conditions: { ifMatch: etag } } : {});
    },
    /** Rollback: delete the image only if it still holds the planned bytes (read, hash, then delete on the version read). */
    removeIfPlanned: (blobKey: string, plannedSha256: string): Promise<'deleted' | 'absent'> => {
      const client = container.getBlobClient(`${COMMUNITY_DEBATES}/${blobKey}`);
      return deleteImageIfPlanned(
        async () => {
          try { const buf = await client.downloadToBuffer(); const props = await client.getProperties(); return { bytes: new Uint8Array(buf), ...(props.etag ? { etag: props.etag } : {}) }; } catch (err) {
            if ((err as { statusCode?: number }).statusCode === 404) { log.server.warn({ blobKey }, 'Rollback: the image blob is already gone: nothing to delete'); return null; }
            throw err;
          }
        },
        async etag => { await client.deleteIfExists(etag ? { conditions: { ifMatch: etag } } : {}); },
        plannedSha256,
      );
    },
  };
}

// ── Out-dir files ──

/**
 * Keeps one picked image under its content-addressed name. Two debates can pick the SAME bytes (same sha256, same file): an existing file whose bytes hash to the name
 * is the same image, written already, and counts as kept (t/2244: the first dry run crashed on EEXIST). A file that exists with different bytes is refused.
 */
export function keepImageFile(file: string, sha: string, bytes: Uint8Array): void {
  try { fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 }); } catch (err) {
    if ((err as { code?: string }).code !== 'EEXIST') throw err; // telemetry — silent by design: only 'already exists' is handled below; any other error is rethrown
    if (sha256Bytes(new Uint8Array(fs.readFileSync(file))) !== sha) stop(`the kept image file ${path.basename(file)} exists with different bytes (not its own hash): remove the out-dir and run again`);
  }
}

const PLAN_FILE = 'plan-images.json';
const FROZEN_FILE = 'frozen-images.json';
const TITLES_FILE = 'titles-images.json';
const imagePath = (outDir: string, sha: string): string => path.join(outDir, 'images', sha);

/** Dry-run artefacts: the plan, the frozen record (read-only) and the kept images. Refuses a non-empty out-dir (never two signed plans in flight). */
function writePlanFiles(outDir: string, plan: ImagePlan): { frozenSha256: string } {
  const planText = JSON.stringify(plan, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, PLAN_FILE), planText, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const f = writeFrozenRecord(outDir, FROZEN_FILE, {
    tool: 'leadImageBackfill', ticket: TICKET, store: plan.store, planSha256: plan.planSha256, planFileSha256: sha256(planText),
    writes: plan.entries.length, counts: plan.counts, aiCalls: plan.aiCalls, aiSpendUsd: plan.aiSpendUsd,
  }, plan.entries.map(e => e.keySha256).sort());
  return { frozenSha256: f.sha256 };
}

// ── The pick (one search plus up to a few downloads; never a model) ──

/** The registry price of the phrase model, or a refusal: a priced meter is what makes the cap real. */
function phrasePrice(): Price {
  const reg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'ai-models.json'), 'utf8')) as { pricing?: Record<string, { inputPer1M?: number; outputPer1M?: number }> };
  const p = reg.pricing?.[PHRASE_MODEL];
  if (!p || typeof p.inputPer1M !== 'number' || typeof p.outputPer1M !== 'number') stop(`ai-models.json has no price for ${PHRASE_MODEL}`);
  return { inputPer1M: p.inputPer1M, outputPer1M: p.outputPer1M };
}

/** The phrase model behind the meter, or undefined (path off) when no key is set. A stopped meter makes `generate` throw, so the pick degrades to the title cascade. */
function makePhrasing(meter: SpendMeter, key: string | undefined = process.env.GEMINI_API_KEY): { model: string; pricing: Price; maxTokens: number; timeoutMs: number; generate: (p: string) => Promise<{ text: string; model?: string }>; warn: () => void } | undefined {
  if (!key) return undefined;
  const { apiModelId, backend } = resolveModel(loadModelRegistry(REPO_ROOT), PHRASE_MODEL);
  const m: PhraseModel = { model: PHRASE_MODEL, pricing: phrasePrice(), maxTokens: PHRASE_MAX_TOKENS, timeoutMs: PHRASE_TIMEOUT_MS };
  const generate = meteredGenerate(meter, m, async (prompt) => {
    const res = await callProvider(fetch, backend, prompt, apiModelId, key, { maxTokens: m.maxTokens, temperature: 0.2, jsonMode: true, timeoutMs: m.timeoutMs, requestedModelId: PHRASE_MODEL });
    return { text: res.text, ...(res.providerReportedModel ? { model: res.providerReportedModel } : {}), usage: res.usage };
  });
  return { ...m, generate, warn: () => { /* the plan counts every outcome */ } };
}

export const PHRASE_USAGE_ID = LEAD_IMAGE_QUERY_USAGE_ID;

function makePick(meter: SpendMeter, denied: ReadonlySet<string> = new Set(), counter: { hits: number } = { hits: 0 }, overrides: ReadonlyMap<string, string> = new Map()): (input: { debateId: string; title: string; keySha256: string }) => Promise<PickOutcome> {
  const fetch = denyImagesByHash(leadImageFetchOver(fetchUrlForPromptBinary as never), denied, counter);
  const phrasing = makePhrasing(meter);
  if (!phrasing) console.log('phrase path OFF: GEMINI_API_KEY is not set in this shell, so no model call is made (title cascade only)');
  return async (input) => {
    let captured: Uint8Array | undefined;
    const override = overrides.get(input.keySha256);
    if (override !== undefined) { // a TL-reviewed phrase: searched alone, no title cascade and no model call (no spend)
      const picked = await pickAndStoreLeadImage({
        fetch, store: { write: async (_key, bytes) => { captured = bytes; } }, warn: () => { /* listed in the plan */ },
      }, { debateId: input.debateId, title: input.title, phrases: [override] });
      return captured ? { ...picked, bytes: captured } : picked;
    }
    const res = await pickLeadImageWithPhrases({
      fetch,
      store: { write: async (_key, bytes) => { captured = bytes; } }, // the dry run keeps the bytes; nothing is stored
      warn: () => { /* the plan lists every debate without an image, with its outcome */ },
    }, input, phrasing);
    return captured ? { ...res, bytes: captured } : res;
  };
}

/** The targets' titles by key hash, so the pick's query can be measured offline (counts only). The titles are the published ones. */
async function writeTitles(outDir: string, store: Store): Promise<void> {
  const titles: Record<string, string> = {};
  for await (const f of store.list()) { const c = classify(f.key, f.raw); if (c.kind === 'target') titles[sha256(f.key)] = c.target.title; }
  fs.writeFileSync(path.join(outDir, TITLES_FILE), JSON.stringify(titles, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
}

// ── Commands ──

async function runDryRun(a: Record<string, string[]>, store: Store): Promise<void> {
  const outDir = assertPrivateOutDir(need(a, 'out-dir', 'outside every repo'));
  fs.mkdirSync(path.join(outDir, 'images'), { recursive: true, mode: 0o700 });
  if (fs.readdirSync(outDir).some(n => n !== 'images') || fs.readdirSync(path.join(outDir, 'images')).length > 0) stop(`--out-dir ${outDir} already holds a plan or images: use a fresh directory for a fresh dry run`);
  const limit = one(a, 'limit');
  const pacing = Number(one(a, 'pacing-ms') ?? '3000');
  if (!Number.isFinite(pacing) || pacing < 0) stop('--pacing-ms must be a number of milliseconds');
  if (limit !== undefined && !(Number(limit) >= 1)) stop('--limit must be a number of at least 1');
  const denied = parseDenyHashes(a['deny-image']); // before any search: a malformed value stops the run
  const denyCounter = { hits: 0 };
  const overrides = parseQueryOverrides(a['query-override']); // before any search: a malformed value stops the run
  const meter = new SpendMeter(AI_SHARE_CAP_USD, phrasePrice()); // counts the phrase calls (D-188) against D-183's $0.40 image share
  // A crash must still report what the run spent (the operator cannot read the meter afterwards): the line goes out before the error does.
  const plan = await dryRun({
    files: store.list(), pick: makePick(meter, denied, denyCounter, overrides), meter, ticket: TICKET, store: 'prod',
    saveImage: (sha, bytes) => { keepImageFile(imagePath(outDir, sha), sha, bytes); },
    sleep: ms => new Promise<void>(r => setTimeout(r, ms)), pacingMs: pacing,
    ...(limit !== undefined ? { limit: Number(limit) } : {}),
    ...(overrides.size > 0 ? { onlyKeys: new Set(overrides.keys()) } : {}), // an override run looks at those debates only
  }).catch((err: unknown) => { console.error(`dry run FAILED after: ${aiSpendLine(meter)}`); throw err; });
  let frozenSha256: string;
  try { frozenSha256 = writePlanFiles(outDir, plan).frozenSha256; await writeTitles(outDir, store); } catch (err) { /* telemetry — silent by design: the spend line is printed and the error rethrown unchanged */
    console.error(`writing the plan FAILED after: ${aiSpendLine(meter)}`);
    throw err;
  }
  for (const l of summaryLines(plan, meter)) console.log(l);
  if (overrides.size > 0) console.log(`query overrides: ${overrides.size} debate(s) searched with a reviewed phrase, all others not selected`);
  if (denied.size > 0) console.log(`denied images: ${denied.size} on the list, ${denyCounter.hits} candidate download(s) refused`);
  console.log(`frozen record sha256 ${frozenSha256}`);
}

function readPlan(outDir: string): { plan: ImagePlan; frozen: { planSha256: string; planFileSha256: string }; frozenFileSha256: string } {
  const planText = fs.readFileSync(path.join(outDir, PLAN_FILE), 'utf8');
  const frozenText = fs.readFileSync(path.join(outDir, FROZEN_FILE), 'utf8');
  const plan = JSON.parse(planText) as ImagePlan;
  const frozen = (JSON.parse(frozenText) as { header: { planSha256: string; planFileSha256: string } }).header;
  if (sha256(planText) !== frozen.planFileSha256 || planHashOf(plan.entries) !== frozen.planSha256 || plan.planSha256 !== frozen.planSha256) stop('the plan file does not match the frozen record (hash mismatch): refusing to write');
  return { plan, frozen, frozenFileSha256: sha256(frozenText) };
}

/** One apply or rollback at a time: the lock file is created exclusively and removed when the run ends. A stale lock (a crashed run) is removed by hand after checking no run is live. */
export async function withRunLock<T>(backupDir: string, fn: () => Promise<T>): Promise<T> {
  const lock = path.join(backupDir, 'apply.lock');
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(lock, `${process.pid} ${new Date().toISOString()}\n`, { flag: 'wx', mode: 0o600 }); } catch (err) { /* telemetry — silent by design: the failure is reported by the ActionableError raised here */
    return stop(`another apply or rollback holds ${lock} (or a crashed run left it): ${String(err).slice(0, 120)}`, ['Check that no run is live, remove the lock file by hand, then rerun']);
  }
  try { return await fn(); } finally {
    try { fs.unlinkSync(lock); } catch { /* telemetry — silent by design: the lock may already be gone; the run's own result is what matters */ }
  }
}

async function runApply(a: Record<string, string[]>, store: Store, container: ContainerClient): Promise<void> {
  const outDir = assertPrivateOutDir(need(a, 'out-dir', 'the dry run\'s out-dir'));
  const backupDir = assertPrivateOutDir(need(a, 'backup-dir', 'private, outside repos and the temp dirs'));
  const go = need(a, 'go', 'the ticket comment ref of the hash-bound go');
  assertGoRef(go); // before anything is read
  const expectSha = need(a, 'expect-sha256', 'the plan sha256 named in the hash-bound go');
  const expectFrozen = need(a, 'expect-frozen-sha256', 'the sha256 of the frozen record FILE the go names');
  const exclude = a['exclude-key-sha256'] ?? [];
  assertExcludeHash(need(a, 'expect-exclude-sha256', 'the sha256 of the sorted, LF-joined excluded key hashes; for none, the sha256 of the empty string'), exclude);
  const only = a.only;
  const { plan, frozen, frozenFileSha256 } = readPlan(outDir);
  if (frozenFileSha256 !== expectFrozen) stop('--expect-frozen-sha256 does not equal the sha256 of the frozen record file in the out-dir: the go was bound to a different record', ['Use the frozen record hash named in the go; nothing was written']);
  const io = imageIo(container);
  console.log(`apply: plan ${frozen.planSha256}, frozen file ${frozenFileSha256}, go ${go}, ${only ? `ONLY ${only.length} entr${only.length === 1 ? 'y' : 'ies'} (canary)` : `writes ${plan.entries.length - exclude.length}`}`);
  const meter = new SpendMeter(AI_SHARE_CAP_USD, { inputPer1M: 0, outputPer1M: 0 });
  const r = await withRunLock(backupDir, () => apply({
    plan, expectSha256: expectSha, frozenSha256: frozen.planSha256, go, exclude, ...(only ? { only } : {}), files: store.list(), write: (k, e, n) => store.write(k, e, n),
    backups: new BackupDir(backupDir), meter,
    loadImage: sha => {
      try { return new Uint8Array(fs.readFileSync(imagePath(outDir, sha))); } catch (err) {
        if ((err as { code?: string }).code === 'ENOENT') { log.server.warn({ imageSha256: sha }, 'Kept image is missing from the out-dir: apply will refuse the entry'); return null; }
        throw err;
      }
    },
    putImage: io.put, deleteImage: io.remove,
  }));
  console.log(`written ${r.written}, already done ${r.alreadyDone}, excluded ${r.excluded.length}, conflicts ${r.conflicts.length}, changed since plan ${r.changedSincePlan.length}, missing ${r.missing.length}, orphan images ${r.orphans.length}`);
  if (r.conflicts.length || r.changedSincePlan.length || r.missing.length || r.orphans.length) {
    console.log(`conflict keys: ${r.conflicts.join(',')}; changed: ${r.changedSincePlan.join(',')}; missing: ${r.missing.join(',')}; orphans: ${r.orphans.join(',')}`);
    for (const f of r.failures) console.log(`failed ${f.keySha256}: ${f.reason}`);
  }
}

async function runRollback(a: Record<string, string[]>, store: Store, container: ContainerClient): Promise<void> {
  const outDir = assertPrivateOutDir(need(a, 'out-dir', 'the dry run\'s out-dir'));
  const backupDir = assertPrivateOutDir(need(a, 'backup-dir', 'the apply\'s backup dir'));
  const go = need(a, 'go', 'the ticket comment ref of the go for a rollback');
  const { plan } = readPlan(outDir);
  assertGoRef(go);
  const plannedOf = new Map(plan.entries.map(e => [e.keySha256, { blobKey: e.leadImage.blob_key, sha256: e.imageSha256 }]));
  const io = imageIo(container);
  console.log(`rollback: go ${go}`);
  const r = await withRunLock(backupDir, () => rollback({
    backups: new BackupDir(backupDir), files: store.list(), write: (k, e, n) => store.write(k, e, n),
    afterRestore: async keySha => { const p = plannedOf.get(keySha); if (p) await io.removeIfPlanned(p.blobKey, p.sha256); },
  }));
  console.log(`restored ${r.restored}, changed since apply (left alone) ${r.changedSinceApply.length}, conflicts ${r.conflicts.length}, missing ${r.missing.length}, image deletes failed ${r.restoreFailures.length}`);
  if (r.restoreFailures.length) console.log(`image delete failed for: ${r.restoreFailures.join(',')}`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd !== 'dry-run' && cmd !== 'apply' && cmd !== 'rollback') stop('usage: leadImageBackfillCli.ts dry-run|apply|rollback --out-dir <dir> ...');
  const a = parseArgs(argv, SPECS[cmd]); // before the container is opened: a bad command line reads and writes nothing
  const container = new BlobServiceClient(ACCOUNT_URL, new AzureCliCredential()).getContainerClient(communityContainer());
  const store = communityStore(container);
  if (cmd === 'dry-run') await runDryRun(a, store);
  else if (cmd === 'apply') await runApply(a, store, container);
  else await runRollback(a, store, container);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err: unknown) => { console.error(err instanceof Error ? err.message.split('\n').slice(0, 8).join('\n') : String(err)); process.exit(1); });
