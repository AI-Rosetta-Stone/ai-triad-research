// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2150 (D-162): the title backfill CLI. A data mutation: read /data-mutation first. The logic is in
 * server/storage/debateTitleBackfill.ts (unit-tested, no I/O); this file only wires stores, the model and the files.
 *
 *   DRY RUN (no write; makes the real AI calls under the hard cap):
 *     tsx src/server/storage/debateTitleBackfillCli.ts dry-run --store prod|desktop --out-dir <private dir> [--include-community] [--cap 3]
 *   APPLY (no AI call; writes exactly the signed plan):
 *     tsx src/server/storage/debateTitleBackfillCli.ts apply --store prod|desktop --plan <plan file> --frozen <freeze record> --go <ticket comment ref> --expect-sha256 <plan> --expect-exclude-sha256 <hash> [--exclude-key-sha256 <key>]... [--only <key>]... --backup-dir <private dir>
 *     (--only is a canary: just those entries; --backup-dir keeps each debate's bytes from BEFORE its write, never in a repo or C:	mp)
 *   ROLLBACK (no AI call; restores from the backup only while a debate still holds what apply wrote):
 *     tsx src/server/storage/debateTitleBackfillCli.ts rollback --store prod|desktop --backup-dir <private dir> --go <ticket comment ref>
 *
 * Stores: `prod` reads/writes the blob containers user-content (users/<id>/debates/debate-*.json) and, with
 * --include-community, community (community/debates/debate-*.json), after the user-area pass, so a community copy reuses
 * its source's title. `desktop` reads/writes <data root>/debates/debate-*.json in place and needs --app-closed.
 *
 * Files written by a dry run, into --out-dir (keep it outside every repo: the plan holds the proposed TITLES, which come
 * from private debates): `plan-<store>-<area>.json` (the plan the PI signs) and `frozen-<store>-<area>.json` (hashes only,
 * safe for the data repo's data-mutations/t2150/). The AI key comes from the environment (GEMINI_API_KEY); it is never
 * printed. The model is gemini-2.5-flash-lite (TL, p/50#371): one live call first, and if the provider does not serve
 * that model the run STOPS and asks; it never substitutes another.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlobServiceClient, type ContainerClient } from '@azure/storage-blob';
import { AzureCliCredential } from '@azure/identity';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { callProvider } from '../../../../lib/ai-client/client.js';
import type { GenerateOptions } from '../../../../lib/ai-client/types.js';
import { loadModelRegistry, resolveModel } from '../../../../lib/ai-client/registry.js';
import { draftDebateTitle } from '../../../../lib/debate/debateTitle.js';
import {
  SpendMeter, dryRun, apply, estimateInputTokens, sha256, planHash,
  type Plan, type Target, type DraftResult, type KnownTitle,
} from './debateTitleBackfill.js';

import { userContentContainer } from './userContentContainer.js';
import { communityContainer } from './communityContainer.js';
import { BackupDir, rollback } from './dataMutationCore.js';
import { PRIVATE_DIR_MODE, resolveCap, assertPrivateOutDir, assertGoHash, resolveClassFilter, parseExcludeKeys, parseOnlyKeys, assertExcludeHash } from './debateTitleBackfillGuards.js';
import { isCommunitySidecarId } from '../community/debateItemFile.js';

const TICKET = 't/2150';
const MODEL = 'gemini-2.5-flash-lite';
const ACCOUNT_URL = 'https://staitriadkvwl3nywge4iw.blob.core.windows.net';
const CALL_TIMEOUT_MS = 60_000; // the provider adapters need an explicit timeout (callProvider does not default one)
const MAX_OUTPUT_TOKENS = 2000; // worst case per call, thinking tokens included (the model thinks by default)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

function stop(problem: string, nextSteps: string[] = ['Read the message, fix the cause and rerun; nothing was written']): never {
  throw new ActionableError({ goal: 'Backfill debate titles', problem, location: 'server/storage/debateTitleBackfillCli.ts', nextSteps });
}

function arg(name: string, argv: string[]): string | undefined { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; }
const flag = (name: string, argv: string[]): boolean => argv.includes(`--${name}`);

// ── Stores ──

interface FileRec { key: string; raw: string }
interface Store { list(): AsyncIterable<FileRec>; write(key: string, expectedRaw: string, next: string): Promise<boolean> }

const DEBATE_FILE = /debate-[^/\\]+\.json$/;
export const isDebateFile = (name: string): boolean => DEBATE_FILE.test(name) && !isCommunitySidecarId(name.replace(/\.json$/, ''));

function blobStore(container: ContainerClient, prefix: string, nameRe: RegExp): Store {
  const etags = new Map<string, string>();
  return {
    async *list() {
      for await (const b of container.listBlobsFlat({ prefix })) {
        if (!nameRe.test(b.name) || !isDebateFile(b.name)) continue;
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
        if ((err as { statusCode?: number }).statusCode === 412) return false; // somebody wrote since we read: a conflict, skip
        throw err;
      }
    },
  };
}

function fsStore(dir: string): Store {
  return {
    async *list() {
      for (const name of fs.readdirSync(dir).sort()) {
        if (!isDebateFile(name)) continue;
        yield { key: name, raw: fs.readFileSync(path.join(dir, name), 'utf8') };
      }
    },
    async write(key, expectedRaw, next) {
      const file = path.join(dir, key);
      if (fs.readFileSync(file, 'utf8') !== expectedRaw) return false; // changed since we read it
      const tmp = `${file}.t2150.tmp`;
      fs.writeFileSync(tmp, next, 'utf8');
      fs.renameSync(tmp, file);
      return true;
    },
  };
}

// ── The model, behind the spend meter ──

/** The options every backfill call sends. Typed, no cast: the first dry run made 0 calls because timeoutMs was absent and `as never` hid it from tsc. */
export const BACKFILL_CALL_OPTIONS: GenerateOptions = {
  maxTokens: MAX_OUTPUT_TOKENS, temperature: 0.2, jsonMode: true, timeoutMs: CALL_TIMEOUT_MS, requestedModelId: MODEL,
};

export function makeGenerate(meter: SpendMeter, onServed: (served: string | undefined) => void, call: typeof callProvider = callProvider, key: string | undefined = process.env.GEMINI_API_KEY) {
  const registry = loadModelRegistry(REPO_ROOT);
  const { apiModelId, backend } = resolveModel(registry, MODEL);
  const apiKey = key;
  if (!apiKey) stop('GEMINI_API_KEY is not set in this shell (the key is never printed)', ['Set GEMINI_API_KEY to the key the PI approved for this run, then rerun']);
  return async (prompt: string): Promise<{ text: string; model?: string }> => {
    const estIn = estimateInputTokens(prompt.length);
    if (!meter.permit(estIn, MAX_OUTPUT_TOKENS)) stop(`the $${meter.cap} spend cap would be passed by the next call (spent $${meter.spent.toFixed(4)}); stopping`, ['Nothing further is attempted in this run']);
    let res: Awaited<ReturnType<typeof callProvider>>;
    try {
      res = await call(fetch, backend, prompt, apiModelId, apiKey, { ...BACKFILL_CALL_OPTIONS });
    } catch (err) { // telemetry — silent by design: the spend is recorded below and the error is rethrown to the drafter, which lists the debate
      // Security p/52#208: a call that was sent and then timed out or threw may still have been billed; count it at its worst case, the safe direction.
      meter.record(undefined, estIn, MAX_OUTPUT_TOKENS);
      throw err;
    }
    meter.record(res.usage, estIn, MAX_OUTPUT_TOKENS);
    onServed(res.providerReportedModel);
    return { text: res.text, model: res.providerReportedModel ?? apiModelId };
  };
}

function makeDraft(generate: ReturnType<typeof makeGenerate>): (t: Target) => Promise<DraftResult | null> {
  return async (t) => {
    const out = await draftDebateTitle({
      debateId: t.debateId, sourceType: t.sourceType, sourceRef: t.sourceRef,
      sourceContent: t.cls === 'long_topic' ? t.topicText : t.sourceContent,
      model: MODEL, generate, warn: () => { /* the plan lists every skipped debate; no per-call log line here */ },
    });
    return out ? { title: out.title, provenance: out.provenance, ...(out.model !== undefined ? { model: out.model } : {}) } : null;
  };
}

// ── Commands ──

function price(): { inputPer1M: number; outputPer1M: number } {
  const reg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'ai-models.json'), 'utf8')) as { pricing?: Record<string, { inputPer1M?: number; outputPer1M?: number }> };
  const p = reg.pricing?.[MODEL];
  if (!p || typeof p.inputPer1M !== 'number' || typeof p.outputPer1M !== 'number') stop(`ai-models.json has no price for ${MODEL}`);
  return { inputPer1M: p.inputPer1M, outputPer1M: p.outputPer1M };
}

export function writePlanFiles(outDir: string, store: string, area: string, plan: Plan): void {
  fs.mkdirSync(outDir, { recursive: true, mode: PRIVATE_DIR_MODE });
  const { titleIndex: _titles, ...planOnDisk } = plan; // titles by id stay in memory; the plan file already holds each entry's title
  const planText = JSON.stringify(planOnDisk, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, `plan-${store}-${area}.json`), planText, 'utf8');
  const frozen = {
    ticket: TICKET, go: null, store, area, sha256: plan.planSha256, plan_file_sha256: sha256(planText),
    model: plan.model, cap_usd: plan.capUsd, spent_usd: plan.spentUsd, targets: plan.entries.map(e => e.keySha256).sort(), skip_counts: plan.skipCounts,
  };
  fs.writeFileSync(path.join(outDir, `frozen-${store}-${area}.json`), JSON.stringify(frozen, null, 2) + '\n', 'utf8');
}

function summary(area: string, plan: Plan): void {
  console.log(`[${area}] titles proposed ${plan.entries.length} (reused from source ${plan.entries.filter(e => e.reusedFromSource).length}), listed ${plan.listed.length}, skipped ${JSON.stringify(plan.skipCounts)}, calls ${plan.calls}, spent $${plan.spentUsd}, cap reached ${plan.capReached}, plan sha256 ${plan.planSha256}`);
}

interface Area { area: string; store: Store }

/** Before any real call: does the shared function draft a title for a typed topic (t/2189)? A fake generate, no network, no spend. */
async function requireTopicSupport(): Promise<void> {
  const probe = await draftDebateTitle({
    debateId: 'probe', sourceType: 'topic', sourceRef: '', sourceContent: 'A typed topic that is certainly longer than sixty characters, used only to probe the drafting function.',
    model: MODEL, generate: async () => '{"title":"A valid probe title","description":"First sentence here. Second sentence here."}', warn: () => { /* probe only */ },
  });
  if (probe === null) stop('draftDebateTitle returns nothing for a typed topic: t/2189 (topic support) is not in this checkout, so the long-topic group cannot be titled', ['Rebase on main after t/2189 merges, or ask the Tech Lead to run the url/document group alone as a first step']);
}

async function runDryRun(argv: string[], store: string, areas: Area[]): Promise<void> {
  const outDir = arg('out-dir', argv) ?? stop('--out-dir is required (outside every repo: the plan holds proposed titles)');
  const outDirAbs = assertPrivateOutDir(outDir);
  const cap = resolveCap(arg('cap', argv), store);
  const onlyClass = resolveClassFilter(arg('class', argv));
  await requireTopicSupport();
  const meter = new SpendMeter(cap, price());
  let firstServed: string | undefined; let calls = 0;
  const generate = makeGenerate(meter, served => {
    if (calls++ !== 0) return;
    firstServed = served;
    // TL p/50#371 (1): the first live call must be SERVED by gemini-2.5-flash-lite. If it is not, stop and ask; never substitute.
    if (served !== undefined && !served.includes(MODEL)) stop(`the provider served "${served}", not ${MODEL}`, ['Stop and ask the Tech Lead; do not substitute a model']);
  });
  const draft = makeDraft(generate);
  let sourceTitles: ReadonlyMap<string, KnownTitle> | undefined;
  for (const a of areas) {
    const plan = await dryRun({ files: a.store.list(), draft, meter, ticket: TICKET, store, model: MODEL, ...(sourceTitles ? { sourceTitles } : {}), ...(onlyClass ? { onlyClass } : {}) });
    writePlanFiles(outDirAbs, store, a.area, plan);
    summary(a.area, plan);
    sourceTitles = new Map(Object.entries(plan.titleIndex)); // the user-area titles feed the community pass
  }
  console.log(`first call served by: ${firstServed ?? '(provider reported none)'}; total spent $${meter.spent.toFixed(4)} of $${meter.cap}`);
}

/** The plan and its frozen record, which must agree to the byte and the hash: otherwise the run stops before any write. */
function readSignedPlan(planFile: string, frozenFile: string): { plan: Plan; frozen: { sha256: string; plan_file_sha256: string; area: string } } {
  const planText = fs.readFileSync(planFile, 'utf8');
  const frozen = JSON.parse(fs.readFileSync(frozenFile, 'utf8')) as { sha256: string; plan_file_sha256: string; area: string };
  const plan = JSON.parse(planText) as Plan;
  if (sha256(planText) !== frozen.plan_file_sha256 || planHash(plan.entries) !== frozen.sha256 || plan.planSha256 !== frozen.sha256) stop('the plan file does not match the frozen record (hash mismatch): refusing to write');
  return { plan, frozen };
}

/** apply: no AI call; the plan and the frozen record must agree, and the TL's go is named. */
export async function runApply(argv: string[], areas: Area[]): Promise<void> {
  const planFile = arg('plan', argv) ?? stop('--plan is required');
  const frozenFile = arg('frozen', argv) ?? stop('--frozen is required');
  const go = arg('go', argv) ?? stop('--go <ticket comment ref of the hash-bound go> is required');
  const expectSha = arg('expect-sha256', argv) ?? stop('--expect-sha256 <the plan sha256 named in the hash-bound go> is required');
  const exclude = parseExcludeKeys(argv); // before the plan is read: a flag with no value stops the run
  const only = parseOnlyKeys(argv); // a canary: the same go, one or a few entries
  const backupDir = assertPrivateOutDir(arg('backup-dir', argv) ?? stop('--backup-dir is required: a private directory (outside every repo, not C:\\tmp) that holds each debate\'s bytes from BEFORE its write, for rollback'));
  const expectExclude = arg('expect-exclude-sha256', argv) ?? stop('--expect-exclude-sha256 is required (the sha256 of the sorted, LF-joined --exclude-key-sha256 values; for no exclusions, the sha256 of the empty string)');
  assertExcludeHash(expectExclude, exclude); // before the plan is read and before any write
  const { plan, frozen } = readSignedPlan(planFile, frozenFile);
  assertGoHash(expectSha, frozen.sha256, plan.planSha256);
  const target = areas.find(a => a.area === frozen.area) ?? stop(`the frozen record names area "${frozen.area}", which this --store/flags do not include`);
  console.log(`apply ${frozen.area}: plan ${frozen.sha256}, go ${go}`);
  for (const x of exclude) console.log(`excluded (written nothing): ${x}`);
  if (only) console.log(`CANARY: only ${only.length} entr${only.length === 1 ? 'y' : 'ies'} will be written`);
  const r = await apply({ plan, files: target.store.list(), write: (k, e, n) => target.store.write(k, e, n), exclude, backups: new BackupDir(backupDir), ...(only ? { only } : {}) });
  console.log(`excluded ${r.excluded.length}, written ${r.written}, already titled ${r.alreadyTitled}, conflicts ${r.conflicts.length}, missing ${r.missing.length}, not selected ${r.notSelected}`);
  if (r.conflicts.length || r.missing.length) console.log(`conflict ids: ${r.conflicts.join(',')}; missing ids: ${r.missing.join(',')}`);
}

/** rollback: restores each backed-up debate ONLY while it still holds exactly what apply wrote (If-Match on the etag read now); a debate edited since is listed, never overwritten. No AI call. */
export async function runRollback(argv: string[], areas: Area[]): Promise<void> {
  const go = arg('go', argv) ?? stop('--go <ticket comment ref> is required');
  const backupDir = assertPrivateOutDir(arg('backup-dir', argv) ?? stop('--backup-dir is required (the apply\'s backup directory)'));
  const area = areas[0] ?? stop('no store area');
  console.log(`rollback ${area.area}: backup ${backupDir}, go ${go}`);
  const r = await rollback({ backups: new BackupDir(backupDir), files: area.store.list(), write: (k, e, n) => area.store.write(k, e, n) });
  console.log(`restored ${r.restored}, changed since apply ${r.changedSinceApply.length}, conflicts ${r.conflicts.length}, missing ${r.missing.length}`);
  if (r.changedSinceApply.length || r.conflicts.length || r.missing.length) console.log(`changed: ${r.changedSinceApply.join(',')}; conflicts: ${r.conflicts.join(',')}; missing: ${r.missing.join(',')}`);
}

function buildAreas(argv: string[], store: string): Area[] {
  if (store === 'desktop') {
    const root = arg('data-root', argv) ?? process.env.AI_TRIAD_DATA_ROOT ?? path.join(REPO_ROOT, '..', 'ai-triad-data');
    if (!flag('app-closed', argv)) stop('the desktop app must be closed while this runs (it saves debates); rerun with --app-closed once it is');
    return [{ area: 'desktop', store: fsStore(path.resolve(root, 'debates')) }];
  }
  const svc = new BlobServiceClient(ACCOUNT_URL, new AzureCliCredential());
  const userContent = userContentContainer();
  const areas: Area[] = [{ area: userContent, store: blobStore(svc.getContainerClient(userContent), 'users/', /^users\/[^/]+\/debates\//) }];
  if (flag('include-community', argv)) {
    const community = communityContainer();
    areas.push({ area: community, store: blobStore(svc.getContainerClient(community), 'community/debates/', /^community\/debates\//) });
  }
  return areas;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const store = arg('store', argv);
  if ((cmd !== 'dry-run' && cmd !== 'apply' && cmd !== 'rollback') || (store !== 'prod' && store !== 'desktop')) stop('usage: debateTitleBackfillCli.ts dry-run|apply|rollback --store prod|desktop ...');
  const areas = buildAreas(argv, store);
  if (cmd === 'dry-run') await runDryRun(argv, store, areas); else if (cmd === 'apply') await runApply(argv, areas); else await runRollback(argv, areas);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err: unknown) => { console.error(err instanceof Error ? err.message.split('\n').slice(0, 8).join('\n') : String(err)); process.exit(1); });
