// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2538: the Community chat short-title backfill CLI. A data mutation: read /data-mutation first. The logic is in server/storage/chatTitleBackfill.ts
 * (unit-tested, no I/O); this file wires the store, the model and the files. A near copy of debateTitleBackfillCli.ts (t/2150): the same guards.
 *
 *   DRY RUN (no write; makes the real AI calls under the hard cap):
 *     tsx src/server/storage/chatTitleBackfillCli.ts dry-run --store prod --out-dir <private dir> [--cap 3]
 *   APPLY (no AI call; writes exactly the signed plan):
 *     tsx src/server/storage/chatTitleBackfillCli.ts apply --store prod --plan <plan file> --frozen <freeze record> --go <ticket comment ref> --expect-sha256 <plan> --expect-exclude-sha256 <hash> [--exclude-key-sha256 <key>]... [--only <key>]... --backup-dir <private dir>
 *   ROLLBACK (no AI call; restores only while a chat still holds what apply wrote):
 *     tsx src/server/storage/chatTitleBackfillCli.ts rollback --store prod --backup-dir <private dir> --go <ticket comment ref>
 *
 * The store is the Community container (AZURE_COMMUNITY_CONTAINER, default `community`), blobs `community/chats/chat-<id>.json`. The container name is printed first:
 * check it against the real account before a plan is trusted (Rosetta Stone 2 has not listed it, t/2538#3).
 *
 * A dry run writes into --out-dir (private, outside every repo): `plan-chats.json`, `frozen-chats.json` (hashes only) and `list-chats.md`, the readable list for the readers
 * (per chat: its id, the full topic as drafted from, the proposed short title). The AI key is GEMINI_API_KEY; it is never printed. The model is the one the debate backfill
 * uses (gemini-2.5-flash-lite); a first call served by another model stops the run.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlobServiceClient, type ContainerClient } from '@azure/storage-blob';
import { AzureCliCredential } from '@azure/identity';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { draftShortTitle } from '../../../../lib/debate/debateTitle.js';
import { SpendMeter, sha256 } from './debateTitleBackfill.js';
import { makeGenerate } from './debateTitleBackfillCli.js';
import { BackupDir, rollback } from './dataMutationCore.js';
import { PRIVATE_DIR_MODE, resolveCap, assertPrivateOutDir, assertGoHash, parseExcludeKeys, parseOnlyKeys, assertExcludeHash } from './debateTitleBackfillGuards.js';
import { communityContainer } from './communityContainer.js';
import { chatDryRun, chatApply, chatPlanHash, CHAT_SHORT_TITLE_MAX_CHARS, classifyChat, type ChatPlan, type ChatTarget, type ChatDraft } from './chatTitleBackfill.js';

const TICKET = 't/2538';
const MODEL = 'gemini-2.5-flash-lite';
const ACCOUNT_URL = 'https://staitriadkvwl3nywge4iw.blob.core.windows.net';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const CHAT_BLOB = /^community\/chats\/chat-[^/\\]+\.json$/;

function stop(problem: string, nextSteps: string[] = ['Read the message, fix the cause and rerun; nothing was written']): never {
  throw new ActionableError({ goal: 'Backfill chat short titles', problem, location: 'server/storage/chatTitleBackfillCli.ts', nextSteps });
}
function arg(name: string, argv: string[]): string | undefined { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; }

// ── Store ──

interface FileRec { key: string; raw: string }
interface Store { list(): AsyncIterable<FileRec>; write(key: string, expectedRaw: string, next: string): Promise<boolean> }

export function chatBlobStore(container: ContainerClient): Store {
  const etags = new Map<string, string>();
  return {
    async *list() {
      for await (const b of container.listBlobsFlat({ prefix: 'community/chats/' })) {
        if (!CHAT_BLOB.test(b.name)) continue; // the index and anything else in the folder are not chats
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

export function openStore(argv: string[]): { store: Store; container: string } {
  if (arg('store', argv) !== 'prod') stop('--store prod is required (the Community chats live only in the blob container)');
  const container = communityContainer();
  console.log(`community container: ${container} (blobs community/chats/chat-<id>.json); confirm it is the one you mean`);
  const svc = new BlobServiceClient(ACCOUNT_URL, new AzureCliCredential());
  return { store: chatBlobStore(svc.getContainerClient(container)), container };
}

// ── Dry run ──

function price(): { inputPer1M: number; outputPer1M: number } {
  const reg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'ai-models.json'), 'utf8')) as { pricing?: Record<string, { inputPer1M?: number; outputPer1M?: number }> };
  const p = reg.pricing?.[MODEL];
  if (!p || typeof p.inputPer1M !== 'number' || typeof p.outputPer1M !== 'number') stop(`ai-models.json has no price for ${MODEL}`);
  return { inputPer1M: p.inputPer1M, outputPer1M: p.outputPer1M };
}

type Generate = ReturnType<typeof makeGenerate>;

export function makeChatDraft(generate: Generate, warn: (m: string) => void = () => { /* the plan lists every skipped chat; no per-call log line here */ }): (t: ChatTarget) => Promise<ChatDraft | null> {
  return async (t) => {
    const out = await draftShortTitle({ kind: 'chat', text: t.topicText, maxChars: CHAT_SHORT_TITLE_MAX_CHARS, model: MODEL, generate, warn: (...a: unknown[]) => warn(a.map(String).join(' ')) });
    return out ? { title: out.title, provenance: out.provenance, ...(out.model !== undefined ? { model: out.model } : {}) } : null;
  };
}

/** The readable list for the readers: per chat the full topic as drafted from and the proposed short title. Private: it holds chat text. */
export function readableList(plan: ChatPlan, topics: ReadonlyMap<string, string>): string {
  const rows = plan.entries.map((e, i) => `${i + 1}. chat \`${e.chatId}\` (key ${e.keySha256.slice(0, 12)})\n   - topic: ${(topics.get(e.keySha256) ?? '').replace(/\s+/g, ' ')}\n   - proposed short title (${e.shortTitle.length} chars): ${e.shortTitle}`);
  return `# Chat short titles, dry run (${TICKET})\n\nplan sha256 ${plan.planSha256}; ${plan.entries.length} proposed, ${plan.listed.length} listed, skipped ${JSON.stringify(plan.skipCounts)}; spent $${plan.spentUsd} of $${plan.capUsd}\n\n${rows.join('\n')}\n`;
}

export function writePlanFiles(outDir: string, store: string, plan: ChatPlan, topics: ReadonlyMap<string, string>): void {
  fs.mkdirSync(outDir, { recursive: true, mode: PRIVATE_DIR_MODE });
  const planText = JSON.stringify(plan, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, 'plan-chats.json'), planText, 'utf8');
  const frozen = {
    ticket: TICKET, go: null, store, area: 'chats', sha256: plan.planSha256, plan_file_sha256: sha256(planText),
    model: plan.model, cap_usd: plan.capUsd, spent_usd: plan.spentUsd, targets: plan.entries.map(e => e.keySha256).sort(), skip_counts: plan.skipCounts,
  };
  fs.writeFileSync(path.join(outDir, 'frozen-chats.json'), JSON.stringify(frozen, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'list-chats.md'), readableList(plan, topics), 'utf8');
}

async function runDryRun(argv: string[]): Promise<void> {
  const outDirAbs = assertPrivateOutDir(arg('out-dir', argv) ?? stop('--out-dir is required (outside every repo: the plan and the list hold chat text)'));
  const cap = resolveCap(arg('cap', argv), 'prod');
  const { store } = openStore(argv);
  const meter = new SpendMeter(cap, price());
  let calls = 0;
  const generate = makeGenerate(meter, served => {
    if (calls++ !== 0) return;
    if (served !== undefined && !served.includes(MODEL)) stop(`the provider served "${served}", not ${MODEL}`, ['Stop and ask the Tech Lead; do not substitute a model']);
  });
  const topics = new Map<string, string>();
  async function* seen(): AsyncIterable<FileRec> { for await (const f of store.list()) { const c = classifyChat(f.raw); if (c.kind === 'target') topics.set(sha256(f.key), c.target.topicText); yield f; } }
  const plan = await chatDryRun({ files: seen(), draft: makeChatDraft(generate), meter, ticket: TICKET, store: 'prod', model: MODEL });
  writePlanFiles(outDirAbs, 'prod', plan, topics);
  console.log(`titles proposed ${plan.entries.length}, listed ${plan.listed.length}, skipped ${JSON.stringify(plan.skipCounts)}, calls ${plan.calls}, spent $${plan.spentUsd}, cap reached ${plan.capReached}, plan sha256 ${plan.planSha256}`);
}

// ── Apply and rollback ──

function readSignedPlan(planFile: string, frozenFile: string): { plan: ChatPlan; frozen: { sha256: string; plan_file_sha256: string } } {
  const planText = fs.readFileSync(planFile, 'utf8');
  const frozen = JSON.parse(fs.readFileSync(frozenFile, 'utf8')) as { sha256: string; plan_file_sha256: string };
  const plan = JSON.parse(planText) as ChatPlan;
  if (sha256(planText) !== frozen.plan_file_sha256 || chatPlanHash(plan.entries) !== frozen.sha256 || plan.planSha256 !== frozen.sha256) stop('the plan file does not match the frozen record (hash mismatch): refusing to write');
  return { plan, frozen };
}

export async function runApply(argv: string[], store: Store): Promise<void> {
  const planFile = arg('plan', argv) ?? stop('--plan is required');
  const frozenFile = arg('frozen', argv) ?? stop('--frozen is required');
  const go = arg('go', argv) ?? stop('--go <ticket comment ref of the hash-bound go> is required');
  const expectSha = arg('expect-sha256', argv) ?? stop('--expect-sha256 <the plan sha256 named in the hash-bound go> is required');
  const exclude = parseExcludeKeys(argv); // before the plan is read: a flag with no value stops the run
  const only = parseOnlyKeys(argv); // a canary: the same go, one or a few entries
  const backupDir = assertPrivateOutDir(arg('backup-dir', argv) ?? stop('--backup-dir is required: a private directory (outside every repo, not C:\\tmp) that holds each chat\'s bytes from BEFORE its write, for rollback'));
  assertExcludeHash(arg('expect-exclude-sha256', argv) ?? stop('--expect-exclude-sha256 is required (the sha256 of the sorted, LF-joined --exclude-key-sha256 values; for none, the sha256 of the empty string)'), exclude);
  const { plan, frozen } = readSignedPlan(planFile, frozenFile);
  assertGoHash(expectSha, frozen.sha256, plan.planSha256);
  console.log(`apply chats: plan ${frozen.sha256}, go ${go}`);
  for (const x of exclude) console.log(`excluded (written nothing): ${x}`);
  if (only) console.log(`CANARY: only ${only.length} entr${only.length === 1 ? 'y' : 'ies'} will be written`);
  const r = await chatApply({ plan, files: store.list(), write: (k, e, n) => store.write(k, e, n), exclude, backups: new BackupDir(backupDir), ...(only ? { only } : {}) });
  console.log(`excluded ${r.excluded.length}, written ${r.written}, already titled ${r.alreadyTitled}, conflicts ${r.conflicts.length}, missing ${r.missing.length}, not selected ${r.notSelected}`);
  if (r.conflicts.length || r.missing.length) console.log(`conflict ids: ${r.conflicts.join(',')}; missing ids: ${r.missing.join(',')}`);
}

export async function runRollback(argv: string[], store: Store): Promise<void> {
  const go = arg('go', argv) ?? stop('--go <ticket comment ref> is required');
  const backupDir = assertPrivateOutDir(arg('backup-dir', argv) ?? stop('--backup-dir is required (the apply\'s backup directory)'));
  console.log(`rollback chats: backup ${backupDir}, go ${go}`);
  const r = await rollback({ backups: new BackupDir(backupDir), files: store.list(), write: (k, e, n) => store.write(k, e, n) });
  console.log(`restored ${r.restored}, changed since apply ${r.changedSinceApply.length}, conflicts ${r.conflicts.length}, missing ${r.missing.length}`);
  if (r.changedSinceApply.length || r.conflicts.length || r.missing.length) console.log(`changed: ${r.changedSinceApply.join(',')}; conflicts: ${r.conflicts.join(',')}; missing: ${r.missing.join(',')}`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd !== 'dry-run' && cmd !== 'apply' && cmd !== 'rollback') stop('usage: chatTitleBackfillCli.ts dry-run|apply|rollback --store prod ...');
  if (cmd === 'dry-run') { await runDryRun(argv); return; }
  const { store } = openStore(argv);
  if (cmd === 'apply') await runApply(argv, store); else await runRollback(argv, store);
}

/** What the CLI prints for a failure. Our own ActionableError keeps its message (we wrote it); anything else (an Azure or provider error can carry a URL, a request id or a header) prints only its class and HTTP status (Security p/228#97). */
export function describeFailure(err: unknown): string {
  if (err instanceof ActionableError) return err.message.split('\n').slice(0, 8).join('\n');
  const status = (err as { statusCode?: unknown; status?: unknown } | null)?.statusCode ?? (err as { status?: unknown } | null)?.status;
  const name = err instanceof Error ? err.constructor.name : typeof err;
  return `${name}${typeof status === 'number' ? ` (HTTP ${status})` : ''}: the run stopped on an unexpected error; the details are not printed`;
}

/** The top-level handler: prints ONLY `describeFailure(err)` and exits 1. Exported with its sinks so a test can prove nothing else is printed. */
export function reportFatal(err: unknown, print: (line: string) => void = console.error, exit: (code: number) => void = (c) => process.exit(c)): void {
  print(describeFailure(err));
  exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err: unknown) => reportFatal(err));
