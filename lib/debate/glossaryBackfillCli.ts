// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Glossary backfill CLI (t/1535; design lib/debate/design/t1535-glossary-backfill.md).
 *
 *   tsx lib/debate/glossaryBackfillCli.ts dry-run --debates-dir <dir> --freeze <freeze.json> [--cap-usd 15]
 *   tsx lib/debate/glossaryBackfillCli.ts run     --debates-dir <dir> --freeze <freeze.json> --stage-dir <dir> --cap-usd 15 [--seed N]
 *   tsx lib/debate/glossaryBackfillCli.ts apply   --debates-dir <dir> --freeze <freeze.json> --stage-dir <dir> --digest <freeze_digest>
 *   tsx lib/debate/glossaryBackfillCli.ts verify  --debates-dir <dir> --freeze <freeze.json>
 *
 * dry-run spends nothing. run spends (the TL's go and a ledger line on t/1050 come first). apply writes into the data
 * directory only when the digest argument equals the freeze's digest. API key: GEMINI_API_KEY or AI_API_KEY (never printed).
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getUsage, callByUsage } from '../ai-client/usageRegistry.js';
import { resolveRepoRoot } from './taxonomyLoader.js';
import { runGlossaryPass } from './glossaryPass.js';
import { validateDebateGlossary } from './debateGlossary.js';
import {
  sha256, PassFailure, insertGlossary, verifyInsertion, scanTopLevel, runBackfill, estimateRemaining, freezeDigest, pickFidelitySample,
  type BackfillTarget, type BackfillItem, type PassOutcome, type LedgerLine, type LedgerStore, type UsageTokens,
} from './glossaryBackfillCore.js';

const USAGE_ID = 'synthesis.glossary';
const KNOWN_CASE = 'b6fd58f0';

interface Args { mode: string; debatesDir: string; freeze: string; stageDir?: string; capUsd: number; seed: number; digest?: string }

function parseArgs(argv: string[]): Args {
  const [mode, ...rest] = argv;
  const get = (name: string): string | undefined => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
  const need = (name: string): string => { const v = get(name); if (!v) throw new Error(`Missing --${name}`); return v; };
  return { mode: mode ?? '', debatesDir: need('debates-dir'), freeze: need('freeze'), stageDir: get('stage-dir'), capUsd: Number(get('cap-usd') ?? 15), seed: Number(get('seed') ?? Date.now() % 1_000_000), digest: get('digest') };
}

interface FreezeRecord {
  schema: 1;
  created_at: string;
  model: string;
  cap_usd: number;
  seed?: number;
  fidelity_sample?: string[];
  fidelity_review: null | { reader: string; verdict: string; at: string };
  freeze_digest?: string;
  spent_usd?: number;
  items: BackfillItem[];
}

function ledgerFile(freezePath: string): string { return `${freezePath}.ledger.jsonl`; }

function fileLedger(p: string): LedgerStore {
  return {
    read: () => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as LedgerLine) : []),
    append: line => { fs.appendFileSync(p, `${JSON.stringify(line)}\n`); },
  };
}

function loadTargets(debatesDir: string): BackfillTarget[] {
  const out: BackfillTarget[] = [];
  for (const file of fs.readdirSync(debatesDir).filter(f => /^debate-.*\.json$/.test(f) && !f.endsWith('-glossary.json')).sort()) {
    const text = fs.readFileSync(path.join(debatesDir, file), 'utf8');
    let doc: { transcript?: { type?: string; content?: unknown }[]; glossary?: unknown };
    try { doc = JSON.parse(text); } catch { continue; }
    if (!Array.isArray(doc.transcript) || !doc.transcript.some(e => e.type === 'concluding')) continue;
    out.push({ file, text, promptChars: doc.transcript.reduce((n, e) => n + String(e.content ?? '').length + 40, 0) });
  }
  return out;
}

function apiKey(): string {
  const k = process.env.GEMINI_API_KEY ?? process.env.AI_API_KEY;
  if (!k) throw new Error('Set GEMINI_API_KEY (or AI_API_KEY) in the environment');
  return k;
}

function saveFreeze(p: string, rec: FreezeRecord): void { fs.writeFileSync(p, `${JSON.stringify(rec, null, 2)}\n`); }

function dryRun(a: Args): void {
  const targets = loadTargets(a.debatesDir);
  const repoRoot = resolveRepoRoot(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
  const usage = getUsage(USAGE_ID, repoRoot);
  const now = () => new Date();
  const items: BackfillItem[] = [];
  const problems: string[] = [];
  for (const t of targets) {
    const stub = insertGlossary(t.text, { schema_version: 1, debate_id: 'dry-run', entries: [] });
    const status = stub.ok ? 'ok' as const : 'refused' as const;
    if (!stub.ok) problems.push(`${t.file}: ${stub.status}: ${stub.reason}`);
    else { const c = verifyInsertion(t.text, stub.text); if (!c.ok) problems.push(`${t.file}: ${c.problems.join(' | ')}`); }
    const hasKey = (() => { const s = scanTopLevel(t.text); return s.ok && s.scan.keys.has('glossary'); })();
    items.push({ file: t.file, status: hasKey ? 'already_done' : status, inputSha: sha256(t.text) });
  }
  const todo = targets.filter(t => items.find(i => i.file === t.file)?.status === 'ok');
  const estimate = estimateRemaining({ targets: todo, model: usage.model, now, ledger: fileLedger(ledgerFile(a.freeze)), typicalOutputTokens: Math.round(usage.maxTokens ?? 4096) / 4 });
  saveFreeze(a.freeze, { schema: 1, created_at: new Date().toISOString(), model: usage.model, cap_usd: a.capUsd, fidelity_review: null, items });
  console.log(JSON.stringify({ mode: 'dry-run', model: usage.model, targets: targets.length, willRun: todo.length, refusedOrDone: targets.length - todo.length, estimateUsd: +estimate.toFixed(3), capUsd: a.capUsd, problems }, null, 1));
  if (estimate > a.capUsd) { console.error(`Estimate ${estimate.toFixed(2)} exceeds the cap ${a.capUsd}: the run would be refused. The TL must raise the cap explicitly.`); process.exitCode = 3; }
}

async function run(a: Args): Promise<void> {
  if (!a.stageDir) throw new Error('Missing --stage-dir');
  fs.mkdirSync(a.stageDir, { recursive: true });
  const repoRoot = resolveRepoRoot(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
  const usage = getUsage(USAGE_ID, repoRoot);
  const key = apiKey();
  const ledger = fileLedger(ledgerFile(a.freeze));
  const targets = loadTargets(a.debatesDir);
  const frozen = JSON.parse(fs.readFileSync(a.freeze, 'utf8')) as FreezeRecord;
  const frozenSha = new Map(frozen.items.map(i => [i.file, i.inputSha]));
  const now = () => new Date();
  const estimate = estimateRemaining({ targets, model: usage.model, now, ledger, typicalOutputTokens: Math.round((usage.maxTokens ?? 4096) / 4) });
  if (estimate > a.capUsd) throw new Error(`Refusing to start: the estimate ${estimate.toFixed(2)} USD at today's price exceeds the cap ${a.capUsd}. The TL must raise the cap in the go.`);
  const changed = targets.filter(t => frozenSha.has(t.file) && frozenSha.get(t.file) !== sha256(t.text)).map(t => t.file);
  if (changed.length > 0) throw new Error(`Input changed since the freeze: ${changed.slice(0, 5).join(', ')}`);

  let usageNow: UsageTokens = {};
  let droppedNow = 0;
  const deps = {
    repoRoot,
    fetch: globalThis.fetch as never,
    resolveApiKey: () => key,
    onUsage: (_b: string, _m: string, _l: number, u?: UsageTokens) => { if (u) usageNow = { promptTokens: (usageNow.promptTokens ?? 0) + (u.promptTokens ?? 0), completionTokens: (usageNow.completionTokens ?? 0) + (u.completionTokens ?? 0), cachedTokens: (usageNow.cachedTokens ?? 0) + (u.cachedTokens ?? 0), totalTokens: (usageNow.totalTokens ?? 0) + (u.totalTokens ?? 0) }; },
  };
  async function passFor(t: BackfillTarget): Promise<PassOutcome> {
    usageNow = {}; droppedNow = 0;
    const doc = JSON.parse(t.text) as { id: string; topic?: { final?: string } | string; transcript: never[] };
    let served: string | undefined;
    const glossary = await runGlossaryPass({
      debateId: doc.id, topic: typeof doc.topic === 'string' ? doc.topic : (doc.topic?.final ?? ''), transcript: doc.transcript, model: USAGE_ID,
      generate: async prompt => { const r = await callByUsage(USAGE_ID, { prompt }, deps); served = r.providerReportedModel; return { text: r.text, ...(r.providerReportedModel ? { model: r.providerReportedModel } : {}) }; },
      warn: (op, err, recovery) => { if (String(err).startsWith('Dropped')) droppedNow++; console.error(`WARN ${t.file} ${op}: ${String(err).slice(0, 160)} (${recovery})`); },
    });
    return { glossary, dropped: droppedNow, model: served, usage: usageNow, transcriptLength: doc.transcript.length };
  }
  const result = await runBackfill({
    targets, model: usage.model, capUsd: a.capUsd, now, ledger, maxOutputTokens: usage.maxTokens ?? 4096,
    stage: (file, text) => { fs.writeFileSync(path.join(a.stageDir!, file), text); },
    // a throw keeps the tokens already spent, so the ledger counts them
    runPass: async t => { try { return await passFor(t); } catch (err) { throw new PassFailure(String(err instanceof Error ? err.message : err), usageNow); } },
  });
  // Every staged output is re-validated.
  for (const i of result.items.filter(x => x.status === 'ok')) {
    const staged = fs.readFileSync(path.join(a.stageDir, i.file), 'utf8');
    const v = validateDebateGlossary((JSON.parse(staged) as { glossary: unknown }).glossary);
    if (!v.ok) throw new Error(`Staged output ${i.file} failed validation`);
  }
  const sample = pickFidelitySample(result.items, a.seed, { include: [KNOWN_CASE] });
  saveFreeze(a.freeze, { ...frozen, seed: a.seed, fidelity_sample: sample, freeze_digest: freezeDigest(result.items), spent_usd: +result.spentUsd.toFixed(4), items: result.items });
  const counts: Record<string, number> = {};
  for (const i of result.items) counts[i.status] = (counts[i.status] ?? 0) + 1;
  console.log(JSON.stringify({ mode: 'run', counts, spentUsd: +result.spentUsd.toFixed(4), stoppedByCap: result.stoppedByCap, freeze_digest: freezeDigest(result.items), sample: sample.length }, null, 1));
  if (result.stoppedByCap) process.exitCode = 4;
}

function apply(a: Args): void {
  if (!a.stageDir) throw new Error('Missing --stage-dir');
  const frozen = JSON.parse(fs.readFileSync(a.freeze, 'utf8')) as FreezeRecord;
  if (!a.digest || a.digest !== frozen.freeze_digest) throw new Error('--digest does not equal the freeze record\'s freeze_digest; refusing to write');
  if (!frozen.fidelity_review || /^(wrong|fail)/i.test(frozen.fidelity_review.verdict)) throw new Error('The freeze has no passing fidelity_review; refusing to write');
  const ok = frozen.items.filter(i => i.status === 'ok' && i.outputSha);
  const writes: { file: string; old: string; next: string; outputSha: string }[] = [];
  for (const i of ok) {
    const target = path.join(a.debatesDir, i.file);
    const old = fs.readFileSync(target, 'utf8');
    if (sha256(old) !== i.inputSha) throw new Error(`${i.file}: the debate changed since the freeze (input sha256 differs); nothing written`);
    const next = fs.readFileSync(path.join(a.stageDir, i.file), 'utf8');
    if (sha256(next) !== i.outputSha) throw new Error(`${i.file}: the staged file differs from the freeze (output sha256); nothing written`);
    const c = verifyInsertion(old, next);
    if (!c.ok) throw new Error(`${i.file}: ${c.problems.join(' | ')}`);
    writes.push({ file: i.file, old, next, outputSha: i.outputSha! });
  }
  for (const w of writes) fs.writeFileSync(path.join(a.debatesDir, w.file), w.next);
  for (const w of writes) { // the bytes actually on disk, not the staged copy
    if (sha256(fs.readFileSync(path.join(a.debatesDir, w.file), 'utf8')) !== w.outputSha) throw new Error(`${w.file}: written bytes differ from the freeze; revert the data branch`);
  }
  console.log(JSON.stringify({ mode: 'apply', written: writes.length }));
}

function verify(a: Args): void {
  const frozen = JSON.parse(fs.readFileSync(a.freeze, 'utf8')) as FreezeRecord;
  const bad: string[] = [];
  for (const i of frozen.items.filter(x => x.status === 'ok' && x.outputSha)) {
    const text = fs.readFileSync(path.join(a.debatesDir, i.file), 'utf8');
    if (sha256(text) !== i.outputSha) { bad.push(`${i.file}: sha256 differs from the freeze`); continue; }
    const v = validateDebateGlossary((JSON.parse(text) as { glossary: unknown }).glossary);
    if (!v.ok) bad.push(`${i.file}: glossary invalid`);
  }
  if (freezeDigest(frozen.items) !== frozen.freeze_digest) bad.push('freeze_digest does not match the items');
  console.log(JSON.stringify({ mode: 'verify', checked: frozen.items.filter(i => i.status === 'ok').length, problems: bad }, null, 1));
  if (bad.length > 0) process.exitCode = 5;
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  if (a.mode === 'dry-run') dryRun(a);
  else if (a.mode === 'run') await run(a);
  else if (a.mode === 'apply') apply(a);
  else if (a.mode === 'verify') verify(a);
  else throw new Error('Mode must be dry-run, run, apply or verify');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(err => { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); });
}
