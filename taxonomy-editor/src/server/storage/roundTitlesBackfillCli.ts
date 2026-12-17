// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2291: the round-titles backfill CLI. A data mutation: read /data-mutation first. The logic is in roundTitlesBackfill.ts and dataMutationCore.ts (unit-tested, no I/O);
 * this file wires the community container, the model and the files. The DRY RUN makes the real `debate.round-titles` calls, one per target debate, under D-183's $0.60
 * share: the key comes from GEMINI_API_KEY (never printed), the call uses the usage's own model, temperature, tokens and timeout from ai-usages.json (never literals here), no
 * retry, and the meter stops the run BEFORE a call that would pass the cap. Without a key the run refuses to start (a dry run with no calls would plan nothing).
 * APPLY makes no AI call and asserts it. Arguments are checked against a fixed list (see leadImageBackfillCli.ts `parseArgs`).
 *
 *   DRY RUN (no write to Azure):
 *     tsx src/server/storage/roundTitlesBackfillCli.ts dry-run --out-dir <private dir> [--limit N]
 *   APPLY (writes exactly the signed plan; no AI):
 *     tsx src/server/storage/roundTitlesBackfillCli.ts apply --out-dir <dir> --backup-dir <private dir> --go <ref> --expect-sha256 <plan hash> \
 *         --expect-frozen-sha256 <frozen record file hash> --expect-exclude-sha256 <hash> [--exclude-key-sha256 <hex>]... [--only <hex>]...
 *   ROLLBACK (restores each item that still equals what apply wrote):
 *     tsx src/server/storage/roundTitlesBackfillCli.ts rollback --out-dir <dir> --backup-dir <dir> --go <ref>
 *
 * The container is `community` (AZURE_COMMUNITY_CONTAINER overrides it for staging) under the signed-in `az` identity: the dry run needs a Reader grant, apply and rollback
 * a scoped contributor grant for the window (DeployAzure). Files in --out-dir (outside every repo): plan-titles.json (private: it holds the generated titles) and
 * frozen-titles.json (hashes only, read-only). Run it AFTER the t/2244 image apply, never at the same time (both write the same items).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlobServiceClient } from '@azure/storage-blob';
import { AzureCliCredential } from '@azure/identity';
import { callByUsage, getUsage } from '../../../../lib/ai-client/usageRegistry.js';
import { loadModelRegistry, resolveModel } from '../../../../lib/ai-client/registry.js';
import type { RetryConfig } from '../../../../lib/ai-client/retry.js';
import { ROUND_TITLES_USAGE_ID } from '../../../../lib/debate/roundTitles.js';
import { communityContainer } from './communityContainer.js';
import { assertPrivateOutDir, assertExcludeHash } from './debateTitleBackfillGuards.js';
import { SpendMeter, type Price } from './debateTitleBackfill.js';
import { BackupDir, rollback, sha256, planHashOf, writeFrozenRecord, aiSpendLine } from './dataMutationCore.js';
import { meteredGenerate, type PhraseModel } from './leadImageBackfill.js';
import { parseArgs, communityStore, withRunLock, one, need, type Store } from './leadImageBackfillCli.js';
import { dryRun, apply, summaryLines, type TitlesPlan } from './roundTitlesBackfill.js';
import { ActionableError } from '../../../../lib/debate/errors.js';

const TICKET = 't/2291';
const ACCOUNT_URL = 'https://staitriadkvwl3nywge4iw.blob.core.windows.net';
/** The round-titles share of the one $1.00 for both backfills (D-183 (a)). */
const AI_SHARE_CAP_USD = 0.6;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const PLAN_FILE = 'plan-titles.json';
const FROZEN_FILE = 'frozen-titles.json';

function stop(problem: string, nextSteps: string[] = ['Read the message, fix the cause and rerun; nothing was written']): never {
  throw new ActionableError({ goal: 'Backfill community round titles', problem, location: 'server/storage/roundTitlesBackfillCli.ts', nextSteps });
}

const SPECS = {
  'dry-run': { 'out-dir': {}, limit: {} },
  apply: {
    'out-dir': {}, 'backup-dir': {}, go: {}, 'expect-sha256': {}, 'expect-frozen-sha256': {}, 'expect-exclude-sha256': {},
    'exclude-key-sha256': { multi: true }, only: { multi: true },
  },
  rollback: { 'out-dir': {}, 'backup-dir': {}, go: {} },
} as const;

/** The usage's model and limits and the registry's price for it. A usage or model that does not resolve, or has no price, refuses the run: a priced meter is what makes the cap real. */
export function resolveUsage(repoRoot: string = REPO_ROOT): { phrase: PhraseModel; price: Price } {
  const usage = getUsage(ROUND_TITLES_USAGE_ID, repoRoot);
  const registry = loadModelRegistry(repoRoot);
  const { apiModelId } = resolveModel(registry, usage.model);
  const p = registry.pricing?.[apiModelId];
  if (!p || typeof p.inputPer1M !== 'number' || typeof p.outputPer1M !== 'number') stop(`ai-models.json has no price for ${apiModelId}`);
  const price = { inputPer1M: p.inputPer1M, outputPer1M: p.outputPer1M };
  return { phrase: { model: usage.model, pricing: price, maxTokens: usage.maxTokens ?? 2048, timeoutMs: usage.timeoutMs ?? 30_000 }, price };
}

/**
 * ONE attempt per debate and no retry, so no unmetered second call. `withRetry` counts ATTEMPTS in `maxRetries` (its loop runs `attempt <= maxRetries`), so one attempt is 1:
 * the first dry run used 0, which never reached the provider (every call 'failed' and was charged its worst case; t/2291).
 */
export const ONE_ATTEMPT: RetryConfig = { maxRetries: 1, strategy: 'fixed', fixedDelays: [0] };

/** The first error text of a run, with the key removed, for the operator: the plan records only `call-failed`. */
function reportFirstError(err: unknown, key: string, seen: { first: boolean }): void {
  if (!seen.first) return;
  seen.first = false;
  console.error(`first model call error: ${String((err as Error)?.message ?? err).split(key).join('[key]').replace(/\s+/g, ' ').slice(0, 300)}`);
}

/** The model call, behind the meter: the usage's own settings (callByUsage), ONE_ATTEMPT, the key from the shell (injectable for the test). */
export function makeGenerate(
  meter: SpendMeter, phrase: PhraseModel, key: string | undefined = process.env.GEMINI_API_KEY, fetchFn: typeof fetch = fetch,
): (prompt: string) => Promise<{ text: string; model?: string }> {
  if (!key) stop('GEMINI_API_KEY is not set in this shell: the dry run makes the model calls and cannot plan without it');
  const seen = { first: true };
  return meteredGenerate(meter, phrase, async (prompt) => {
    try {
      const res = await callByUsage(ROUND_TITLES_USAGE_ID, { prompt }, { repoRoot: REPO_ROOT, fetch: fetchFn, resolveApiKey: () => key, retryConfig: ONE_ATTEMPT });
      return { text: res.text, ...(res.providerReportedModel ? { model: res.providerReportedModel } : {}), usage: res.usage };
    } catch (err) { /* telemetry — silent by design: the first error is printed (key removed) and rethrown unchanged to the metered wrapper */
      reportFirstError(err, key, seen);
      throw err;
    }
  }, 'round-titles');
}

function writePlanFiles(outDir: string, plan: TitlesPlan): { frozenSha256: string } {
  const planText = JSON.stringify(plan, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, PLAN_FILE), planText, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const f = writeFrozenRecord(outDir, FROZEN_FILE, {
    tool: 'roundTitlesBackfill', ticket: TICKET, store: plan.store, planSha256: plan.planSha256, planFileSha256: sha256(planText),
    writes: plan.entries.length, counts: plan.counts, aiCalls: plan.aiCalls, aiSpendUsd: plan.aiSpendUsd,
  }, plan.entries.map(e => e.keySha256).sort());
  return { frozenSha256: f.sha256 };
}

async function runDryRun(a: Record<string, string[]>, store: Store): Promise<void> {
  const outDir = assertPrivateOutDir(need(a, 'out-dir', 'outside every repo'));
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  if (fs.readdirSync(outDir).length > 0) stop(`--out-dir ${outDir} already holds a plan: use a fresh directory for a fresh dry run`);
  const limit = one(a, 'limit');
  if (limit !== undefined && !(Number(limit) >= 1)) stop('--limit must be a number of at least 1');
  const { phrase, price } = resolveUsage();
  const meter = new SpendMeter(AI_SHARE_CAP_USD, price);
  const plan = await dryRun({
    files: store.list(), model: { model: phrase.model, pricing: phrase.pricing, maxTokens: phrase.maxTokens }, generate: makeGenerate(meter, phrase),
    meterStopped: () => meter.isStopped, meter, ticket: TICKET, store: 'prod', ...(limit !== undefined ? { limit: Number(limit) } : {}),
  }).catch((err: unknown) => { console.error(`dry run FAILED after: ${aiSpendLine(meter)}`); throw err; });
  const { frozenSha256 } = writePlanFiles(outDir, plan);
  for (const l of summaryLines(plan, meter)) console.log(l);
  console.log(`frozen record sha256 ${frozenSha256}`);
}

function readPlan(outDir: string): { plan: TitlesPlan; frozen: { planSha256: string; planFileSha256: string }; frozenFileSha256: string } {
  const planText = fs.readFileSync(path.join(outDir, PLAN_FILE), 'utf8');
  const frozenText = fs.readFileSync(path.join(outDir, FROZEN_FILE), 'utf8');
  const plan = JSON.parse(planText) as TitlesPlan;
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
  const meter = new SpendMeter(AI_SHARE_CAP_USD, { inputPer1M: 0, outputPer1M: 0 });
  const r = await withRunLock(backupDir, () => apply({
    plan, expectSha256: expectSha, frozenSha256: frozen.planSha256, go, exclude, ...(only ? { only } : {}), files: store.list(),
    write: (k, e, n) => store.write(k, e, n), backups: new BackupDir(backupDir), meter,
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
  if (cmd !== 'dry-run' && cmd !== 'apply' && cmd !== 'rollback') stop('usage: roundTitlesBackfillCli.ts dry-run|apply|rollback --out-dir <dir> ...');
  const a = parseArgs(argv, SPECS[cmd]); // before the container is opened: a bad command line reads and writes nothing
  const store = communityStore(new BlobServiceClient(ACCOUNT_URL, new AzureCliCredential()).getContainerClient(communityContainer()));
  if (cmd === 'dry-run') await runDryRun(a, store);
  else if (cmd === 'apply') await runApply(a, store);
  else await runRollback(a, store);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err: unknown) => { console.error(err instanceof Error ? err.message.split('\n').slice(0, 8).join('\n') : String(err)); process.exit(1); });
