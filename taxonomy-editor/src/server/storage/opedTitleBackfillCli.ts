// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2573: the Community op-ed short-title backfill CLI. A data mutation: read /data-mutation first. The logic is in server/storage/opedTitleBackfill.ts; the apply and rollback paths are the
 * chat tool's (chatTitleBackfillCli.ts), because an op-ed file carries the same top-level title fields. A copy of that CLI's dry run with the op-ed rules.
 *
 *   DRY RUN (no write; makes the real AI calls under the hard cap):
 *     tsx src/server/storage/opedTitleBackfillCli.ts dry-run --store prod --out-dir <private dir> [--cap 3]
 *   APPLY and ROLLBACK: exactly as chatTitleBackfillCli.ts (`apply|rollback --store prod ...`), run through this file so the store is the op-ed one.
 *
 * The store is the Community container (AZURE_COMMUNITY_CONTAINER, default `community`), blobs `community/opeds/oped-<id>.json`. The container name is printed first.
 * A dry run writes into --out-dir (private, outside every repo): `plan-opeds.json`, `frozen-opeds.json` (hashes only) and `list-opeds.md`, the readable list the TL ruled on (p/156#137): per
 * op-ed, the headline, the lede AS FED TO THE DRAFTER and the drafted title. The AI key is GEMINI_API_KEY; it is never printed. The model is the one the chat and debate backfills use.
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
import { PRIVATE_DIR_MODE, resolveCap, assertPrivateOutDir } from './debateTitleBackfillGuards.js';
import { communityContainer } from './communityContainer.js';
import { runApply, runRollback } from './chatTitleBackfillCli.js';
import type { ChatPlan, ChatDraft } from './chatTitleBackfill.js';
import { opedDryRun, OPED_SHORT_TITLE_MAX_CHARS, type OpedTarget } from './opedTitleBackfill.js';

const TICKET = 't/2573';
const MODEL = 'gemini-2.5-flash-lite';
const ACCOUNT_URL = 'https://staitriadkvwl3nywge4iw.blob.core.windows.net';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const OPED_BLOB = /^community\/opeds\/oped-[^/\\]+\.json$/;

function stop(problem: string, nextSteps: string[] = ['Read the message, fix the cause and rerun; nothing was written']): never {
  throw new ActionableError({ goal: 'Backfill op-ed short titles', problem, location: 'server/storage/opedTitleBackfillCli.ts', nextSteps });
}
function arg(name: string, argv: string[]): string | undefined { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; }

// ── Store ──

interface FileRec { key: string; raw: string }
interface Store { list(): AsyncIterable<FileRec>; write(key: string, expectedRaw: string, next: string): Promise<boolean> }

export function opedBlobStore(container: ContainerClient): Store {
  const etags = new Map<string, string>();
  return {
    async *list() {
      for await (const b of container.listBlobsFlat({ prefix: 'community/opeds/' })) {
        if (!OPED_BLOB.test(b.name)) continue; // the index and anything else in the folder are not op-eds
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

export function openStore(argv: string[]): Store {
  if (arg('store', argv) !== 'prod') stop('--store prod is required (the Community op-eds live only in the blob container)');
  const container = communityContainer();
  console.log(`community container: ${container} (blobs community/opeds/oped-<id>.json); confirm it is the one you mean`);
  return opedBlobStore(new BlobServiceClient(ACCOUNT_URL, new AzureCliCredential()).getContainerClient(container));
}

// ── Dry run ──

function price(): { inputPer1M: number; outputPer1M: number } {
  const reg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'ai-models.json'), 'utf8')) as { pricing?: Record<string, { inputPer1M?: number; outputPer1M?: number }> };
  const p = reg.pricing?.[MODEL];
  if (!p || typeof p.inputPer1M !== 'number' || typeof p.outputPer1M !== 'number') stop(`ai-models.json has no price for ${MODEL}`);
  return { inputPer1M: p.inputPer1M, outputPer1M: p.outputPer1M };
}

type Generate = ReturnType<typeof makeGenerate>;

export function makeOpedDraft(generate: Generate, warn: (m: string) => void = () => { /* the plan lists every skipped op-ed; no per-call log line here */ }): (t: OpedTarget) => Promise<ChatDraft | null> {
  return async (t) => {
    const out = await draftShortTitle({ kind: 'oped', text: t.sourceText, maxChars: OPED_SHORT_TITLE_MAX_CHARS, model: MODEL, generate, warn: (...a: unknown[]) => warn(a.map(String).join(' ')) });
    return out ? { title: out.title, provenance: out.provenance, ...(out.model !== undefined ? { model: out.model } : {}) } : null;
  };
}

/** The readable list for the readers (TL p/156#137): per op-ed, the headline, the lede as fed to the drafter and the drafted title. Private: it holds op-ed text. */
export function readableList(plan: ChatPlan, sources: ReadonlyMap<string, { headline: string; lede: string }>): string {
  const rows = plan.entries.map((e, i) => {
    const s = sources.get(e.keySha256);
    return `${i + 1}. op-ed \`${e.chatId}\` (key ${e.keySha256.slice(0, 12)})\n   - headline (${(s?.headline ?? '').length} chars): ${(s?.headline ?? '').replace(/\s+/g, ' ')}\n   - lede as fed to the drafter: ${(s?.lede ?? '').replace(/\s+/g, ' ')}\n   - drafted title (${e.shortTitle.length} chars): ${e.shortTitle}`;
  });
  return `# Op-ed short titles, dry run (${TICKET})\n\nplan sha256 ${plan.planSha256}; ${plan.entries.length} proposed, ${plan.listed.length} listed, skipped ${JSON.stringify(plan.skipCounts)}; spent $${plan.spentUsd} of $${plan.capUsd}\n\n${rows.join('\n')}\n`;
}

export function writePlanFiles(outDir: string, store: string, plan: ChatPlan, sources: ReadonlyMap<string, { headline: string; lede: string }>): void {
  fs.mkdirSync(outDir, { recursive: true, mode: PRIVATE_DIR_MODE });
  const planText = JSON.stringify(plan, null, 2) + '\n';
  fs.writeFileSync(path.join(outDir, 'plan-opeds.json'), planText, 'utf8');
  const frozen = {
    ticket: TICKET, go: null, store, area: 'opeds', sha256: plan.planSha256, plan_file_sha256: sha256(planText),
    model: plan.model, cap_usd: plan.capUsd, spent_usd: plan.spentUsd, targets: plan.entries.map(e => e.keySha256).sort(), skip_counts: plan.skipCounts,
  };
  fs.writeFileSync(path.join(outDir, 'frozen-opeds.json'), JSON.stringify(frozen, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'list-opeds.md'), readableList(plan, sources), 'utf8');
}

async function runDryRun(argv: string[]): Promise<void> {
  const outDirAbs = assertPrivateOutDir(arg('out-dir', argv) ?? stop('--out-dir is required (outside every repo: the plan and the list hold op-ed text)'));
  const cap = resolveCap(arg('cap', argv), 'prod');
  const store = openStore(argv);
  const meter = new SpendMeter(cap, price());
  let calls = 0;
  const generate = makeGenerate(meter, served => {
    if (calls++ !== 0) return;
    if (served !== undefined && !served.includes(MODEL)) stop(`the provider served "${served}", not ${MODEL}`, ['Stop and ask the Tech Lead; do not substitute a model']);
  });
  const { plan, sources } = await opedDryRun({ files: store.list(), draft: makeOpedDraft(generate), meter, ticket: TICKET, store: 'prod', model: MODEL });
  writePlanFiles(outDirAbs, 'prod', plan, sources);
  console.log(`titles proposed ${plan.entries.length}, listed ${plan.listed.length}, skipped ${JSON.stringify(plan.skipCounts)}, calls ${plan.calls}, spent $${plan.spentUsd}, cap reached ${plan.capReached}, plan sha256 ${plan.planSha256}`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd !== 'dry-run' && cmd !== 'apply' && cmd !== 'rollback') stop('usage: opedTitleBackfillCli.ts dry-run|apply|rollback --store prod ...');
  if (cmd === 'dry-run') { await runDryRun(argv); return; }
  const store = openStore(argv);
  if (cmd === 'apply') await runApply(argv, store); else await runRollback(argv, store);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err: unknown) => { console.error(err instanceof ActionableError ? err.message.split('\n').slice(0, 8).join('\n') : `${err instanceof Error ? err.constructor.name : typeof err}: the run stopped on an unexpected error; the details are not printed`); process.exit(1); });
