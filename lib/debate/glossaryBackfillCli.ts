// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Glossary backfill CLI (t/1535; design lib/debate/design/t1535-glossary-backfill.md).
 *
 *   dry-run  --debates-dir D --freeze F [--cap-usd 15]                         no spend, no data write
 *   run      --debates-dir D --freeze F --stage-dir S --cap-usd 15 [--seed N]  spends; the TL's go and a t/1050 ledger line come first
 *   review   --freeze F --reader NAME --verdict TEXT                            records the fidelity review for the CURRENT digest
 *   exclude  --freeze F --files a.json,b.json                                   drops files the reviewer rejected; recomputes the digest, clears the review
 *   apply    --debates-dir D --freeze F --stage-dir S --digest H                writes into the data directory
 *   verify   --debates-dir D --freeze F [--ref GITREF]                          re-checks written files (and the committed blobs at GITREF)
 *
 * All shas in the freeze are of the LF-normalised UTF-8 text (`hash_form`), the form git stores under text=auto, so a
 * Windows working tree, a clean clone and the committed blob agree. API key: GEMINI_API_KEY or AI_API_KEY (never printed).
 */

import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { getUsage, callByUsage } from '../ai-client/usageRegistry.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { isDebateSidecarFile } from './debateSidecarFiles.js';
import { resolveRepoRoot } from './taxonomyLoader.js';
import { runGlossaryPass, checkGrounding, squash } from './glossaryPass.js';
import { validateDebateGlossary, type DebateGlossary } from './debateGlossary.js';
import {
  lfSha, HASH_FORM, PassFailure, isSystemicFailure, carryForward, insertGlossary, verifyInsertion, scanTopLevel, runBackfill, estimateRemaining,
  freezeDigest, pickFidelitySample,
  type BackfillTarget, type BackfillItem, type PassOutcome, type LedgerLine, type LedgerStore, type UsageTokens,
} from './glossaryBackfillCore.js';

const USAGE_ID = 'synthesis.glossary';
const KNOWN_CASE = 'b6fd58f0';

export interface Args {
  mode: string; debatesDir: string; freeze: string; stageDir?: string; capUsd: number; seed: number; digest?: string;
  forceOverwrite: boolean; reader?: string; verdict?: string; files: string[]; ref?: string; backupDir?: string; allowTempBackup?: boolean; specFile?: string;
}

function parseArgs(argv: string[]): Args {
  const [mode, ...rest] = argv;
  const get = (name: string): string | undefined => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
  const need = (name: string): string => { const v = get(name); if (!v) throw new Error(`Missing --${name}`); return v; };
  return {
    mode: mode ?? '', debatesDir: get('debates-dir') ?? '', freeze: need('freeze'), stageDir: get('stage-dir'), capUsd: Number(get('cap-usd') ?? 15),
    seed: Number(get('seed') ?? Date.now() % 1_000_000), digest: get('digest'), forceOverwrite: rest.includes('--force-overwrite'),
    reader: get('reader'), verdict: get('verdict'), files: (get('files') ?? '').split(',').filter(Boolean), ref: get('ref'), backupDir: get('backup-dir'), specFile: get('spec'),
  };
}

interface FidelityReview { reader: string; verdict: string; at: string; /** The freeze_digest that was reviewed. */ digest: string }

export interface FreezeRecord {
  schema: 1;
  hash_form: typeof HASH_FORM;
  created_at: string;
  model: string;
  cap_usd: number;
  seed?: number;
  fidelity_sample?: string[];
  fidelity_review: null | FidelityReview;
  /** Files a reviewer rejected: out of the digest and out of apply. */
  excluded: string[];
  /** Reviewer removals and definition edits applied to the staged outputs (curate). */
  curation?: { file: string; id: string; action: string; detail: string }[];
  freeze_digest?: string;
  spent_usd?: number;
  items: BackfillItem[];
}

function fail(message: string): never { throw new Error(message); }

const ledgerFile = (freezePath: string): string => `${freezePath}.ledger.jsonl`;

function fileLedger(p: string): LedgerStore {
  return {
    read: () => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as LedgerLine) : []),
    append: line => { fs.appendFileSync(p, `${JSON.stringify(line)}\n`); },
  };
}

interface Loaded { targets: BackfillTarget[]; badBytes: string[] }

/** Debates with a concluding entry. A file whose UTF-8 text does not re-encode to the same bytes is listed in badBytes, never targeted. */
export function loadTargets(debatesDir: string): Loaded {
  const targets: BackfillTarget[] = [];
  const badBytes: string[] = [];
  for (const file of fs.readdirSync(debatesDir).filter(f => /^debate-.*\.json$/.test(f) && !isDebateSidecarFile(f)).sort()) {
    const raw = fs.readFileSync(path.join(debatesDir, file));
    const text = raw.toString('utf8');
    let doc: { transcript?: { type?: string; content?: unknown }[] };
    try { doc = JSON.parse(text); } catch { continue; }
    if (!Array.isArray(doc.transcript) || !doc.transcript.some(e => e.type === 'concluding')) continue;
    if (!Buffer.from(text, 'utf8').equals(raw)) { badBytes.push(file); continue; }
    targets.push({ file, text, promptChars: doc.transcript.reduce((n, e) => n + String(e.content ?? '').length + 40, 0) });
  }
  return { targets, badBytes };
}

function apiKey(): string {
  return process.env.GEMINI_API_KEY ?? process.env.AI_API_KEY ?? fail('Set GEMINI_API_KEY (or AI_API_KEY) in the environment');
}

const saveFreeze = (p: string, rec: FreezeRecord): void => { fs.writeFileSync(p, `${JSON.stringify(rec, null, 2)}\n`); };
const loadFreeze = (p: string): FreezeRecord => JSON.parse(fs.readFileSync(p, 'utf8')) as FreezeRecord;
const here = (): string => resolveRepoRoot(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));

export function assertNoRunHere(a: Args): void {
  if (!fs.existsSync(a.freeze) || a.forceOverwrite) return;
  const old = loadFreeze(a.freeze);
  if (old.freeze_digest || old.spent_usd !== undefined || old.fidelity_review || old.items.some(i => i.outputSha)) {
    fail(`${a.freeze} already holds a run (outputs, digest, spend or review); a dry run would erase it. Use another --freeze path, or pass --force-overwrite.`);
  }
}

function dryRun(a: Args): void {
  const { targets, badBytes } = loadTargets(a.debatesDir);
  const usage = getUsage(USAGE_ID, here());
  const items: BackfillItem[] = [];
  const problems = badBytes.map(f => `${f}: the file's bytes are not valid UTF-8 text (re-encoding would change them); refused`);
  for (const t of targets) {
    const stub = insertGlossary(t.text, { schema_version: 1, debate_id: 'dry-run', entries: [] });
    const scan = scanTopLevel(t.text);
    const hasKey = scan.ok && scan.scan.keys.has('glossary');
    if (!stub.ok) problems.push(`${t.file}: ${stub.status}: ${stub.reason}`);
    else problems.push(...verifyInsertion(t.text, stub.text).problems.map(p => `${t.file}: ${p}`));
    items.push({ file: t.file, status: hasKey ? 'already_done' : stub.ok ? 'ok' : 'refused', inputSha: lfSha(t.text) });
  }
  assertNoRunHere(a);
  const todo = targets.filter(t => items.find(i => i.file === t.file)?.status === 'ok');
  const estimate = estimateRemaining({ targets: todo, model: usage.model, now: () => new Date(), ledger: fileLedger(ledgerFile(a.freeze)), typicalOutputTokens: Math.round((usage.maxTokens ?? 4096) / 4) });
  saveFreeze(a.freeze, { schema: 1, hash_form: HASH_FORM, created_at: new Date().toISOString(), model: usage.model, cap_usd: a.capUsd, fidelity_review: null, excluded: [], items });
  console.log(JSON.stringify({ mode: 'dry-run', model: usage.model, targets: targets.length, willRun: todo.length, refusedOrDone: targets.length - todo.length, estimateUsd: +estimate.toFixed(3), capUsd: a.capUsd, hash_form: HASH_FORM, problems }, null, 1));
  if (estimate > a.capUsd) { console.error(`Estimate ${estimate.toFixed(2)} exceeds the cap ${a.capUsd}: the run would be refused. The TL must raise the cap explicitly.`); process.exitCode = 3; }
}

function sumUsage(a: UsageTokens, u: UsageTokens): UsageTokens {
  const add = (x?: number, y?: number): number => (x ?? 0) + (y ?? 0);
  return { promptTokens: add(a.promptTokens, u.promptTokens), completionTokens: add(a.completionTokens, u.completionTokens), cachedTokens: add(a.cachedTokens, u.cachedTokens), totalTokens: add(a.totalTokens, u.totalTokens) };
}

export interface PassWarnState { dropped: number; failure: string | undefined }

/** A pass WARN: a dropped term is counted; a 'Non-critical' recovery is the pass swallowing an error (parse, billing, auth), i.e. a failure. */
export function trackPassWarn(state: PassWarnState, err: unknown, recovery: string): void {
  if (String(err).startsWith('Dropped')) state.dropped++;
  if (recovery.startsWith('Non-critical')) state.failure = String(err);
}

/** The pass for one debate over the synthesis.glossary usage id, with the tokens it spends tracked in `state`. */
export function makePass(repoRoot: string, key: string): (t: BackfillTarget) => Promise<PassOutcome> {
  const state = { usage: {} as UsageTokens, dropped: 0, failure: undefined as string | undefined };
  const deps = {
    repoRoot, fetch: globalThis.fetch as never, resolveApiKey: () => key,
    onUsage: (_b: string, _m: string, _l: number, u?: UsageTokens) => { if (u) state.usage = sumUsage(state.usage, u); },
  };
  return async t => {
    state.usage = {}; state.dropped = 0; state.failure = undefined;
    try {
      const doc = JSON.parse(t.text) as { id: string; topic?: { final?: string } | string; topic_id?: string; transcript: never[] };
      let served: string | undefined;
      const glossary = await runGlossaryPass({
        debateId: doc.id, topic: typeof doc.topic === 'string' ? doc.topic : (doc.topic?.final ?? ''), transcript: doc.transcript, model: USAGE_ID,
        // A debate saved without a topic id is an AI-topic debate (t/2855).
        otherTopic: doc.topic_id !== undefined && doc.topic_id !== BUILTIN_AI_CONTEXT.id,
        generate: async prompt => { const r = await callByUsage(USAGE_ID, { prompt }, deps); served = r.providerReportedModel; return { text: r.text, ...(r.providerReportedModel ? { model: r.providerReportedModel } : {}) }; },
        warn: (op, err, recovery) => { trackPassWarn(state, err, recovery); console.error(`WARN ${t.file} ${op}: ${String(err).slice(0, 160)} (${recovery})`); },
      });
      // runGlossaryPass swallows its own errors (parse, billing, auth) and returns nothing: that is a failed attempt, not 'no terms'.
      if (state.failure) throw new Error(state.failure);
      return { glossary, dropped: state.dropped, model: served, usage: state.usage, transcriptLength: doc.transcript.length };
    } catch (err) {
      throw new PassFailure(String(err instanceof Error ? err.message : err), state.usage, isSystemicFailure(err));
    }
  };
}

function assertStagedValid(stageDir: string, items: readonly BackfillItem[]): void {
  for (const i of items.filter(x => x.status === 'ok')) {
    const staged = fs.readFileSync(path.join(stageDir, i.file), 'utf8');
    if (!validateDebateGlossary((JSON.parse(staged) as { glossary: unknown }).glossary).ok) fail(`Staged output ${i.file} failed validation`);
  }
}

async function run(a: Args): Promise<void> {
  const stageDir = a.stageDir ?? fail('Missing --stage-dir');
  fs.mkdirSync(stageDir, { recursive: true });
  const repoRoot = here();
  const usage = getUsage(USAGE_ID, repoRoot);
  const key = apiKey();
  const ledger = fileLedger(ledgerFile(a.freeze));
  const { targets, badBytes } = loadTargets(a.debatesDir);
  if (badBytes.length > 0) fail(`Files that do not round-trip as UTF-8: ${badBytes.slice(0, 3).join(', ')}`);
  const frozen = loadFreeze(a.freeze);
  const frozenSha = new Map(frozen.items.map(i => [i.file, i.inputSha]));
  const now = () => new Date();
  const estimate = estimateRemaining({ targets, model: usage.model, now, ledger, typicalOutputTokens: Math.round((usage.maxTokens ?? 4096) / 4) });
  if (estimate > a.capUsd) fail(`Refusing to start: the estimate ${estimate.toFixed(2)} USD at today's price exceeds the cap ${a.capUsd}. The TL must raise the cap in the go.`);
  const changed = targets.filter(t => frozenSha.has(t.file) && frozenSha.get(t.file) !== lfSha(t.text)).map(t => t.file);
  if (changed.length > 0) fail(`Input changed since the freeze: ${changed.slice(0, 5).join(', ')}`);

  const result = await runBackfill({
    targets, model: usage.model, capUsd: a.capUsd, now, ledger, maxOutputTokens: usage.maxTokens ?? 4096,
    stage: (file, text) => { fs.writeFileSync(path.join(stageDir, file), text); },
    runPass: makePass(repoRoot, key),
  });
  // A later run over the same freeze reports finished debates as already_done: carry their earlier output sha forward.
  const merged = carryForward(result.items, frozen.items);
  if (merged.lost.length > 0) fail(`The ledger holds finished debates the freeze has no output for (${merged.lost.slice(0, 3).join(', ')}); the freeze was not rewritten. Start a new freeze and ledger.`);
  assertStagedValid(stageDir, merged.items);
  const digest = freezeDigest(merged.items, frozen.excluded);
  const sample = pickFidelitySample(merged.items, a.seed, { include: [KNOWN_CASE] });
  // fidelity_review is cleared on every run: it is only valid for the digest it reviewed.
  saveFreeze(a.freeze, { ...frozen, seed: a.seed, fidelity_sample: sample, fidelity_review: null, freeze_digest: digest, spent_usd: +result.spentUsd.toFixed(4), items: merged.items });
  const counts: Record<string, number> = {};
  for (const i of merged.items) counts[i.status] = (counts[i.status] ?? 0) + 1;
  console.log(JSON.stringify({ mode: 'run', counts, spentUsd: +result.spentUsd.toFixed(4), stoppedByCap: result.stoppedByCap, abortedReason: result.abortedReason ?? null, freeze_digest: digest, sample: sample.length }, null, 1));
  if (result.abortedReason) { console.error(`ABORTED: ${result.abortedReason}`); process.exitCode = 6; } else if (result.stoppedByCap) process.exitCode = 4;
}

/** The digest the freeze really has: recomputed from its items and exclusions, never trusted from the stored field. */
function currentDigest(frozen: FreezeRecord): string { return freezeDigest(frozen.items, frozen.excluded); }

export function review(a: Args): void {
  const frozen = loadFreeze(a.freeze);
  const reader = a.reader ?? fail('Missing --reader');
  if (/debate[ -]?engine/i.test(reader)) fail('The reader must not be the author of the pass');
  const digest = currentDigest(frozen);
  if (digest !== frozen.freeze_digest) fail('The stored freeze_digest does not match the items; re-run or re-freeze first');
  saveFreeze(a.freeze, { ...frozen, fidelity_review: { reader, verdict: a.verdict ?? fail('Missing --verdict'), at: new Date().toISOString(), digest } });
  console.log(JSON.stringify({ mode: 'review', digest, reader }));
}

export function exclude(a: Args): void {
  const frozen = loadFreeze(a.freeze);
  const known = new Set(frozen.items.filter(i => i.status === 'ok').map(i => i.file));
  const unknown = a.files.filter(f => !known.has(f));
  if (a.files.length === 0 || unknown.length > 0) fail(`--files must name completed debates in the freeze (unknown: ${unknown.join(', ') || 'none given'})`);
  const excluded = [...new Set([...frozen.excluded, ...a.files])].sort();
  const next: FreezeRecord = { ...frozen, excluded, fidelity_review: null };
  next.freeze_digest = currentDigest(next);
  saveFreeze(a.freeze, next);
  console.log(JSON.stringify({ mode: 'exclude', excluded, freeze_digest: next.freeze_digest, note: 'review cleared; a new fidelity review and a new TL go name the new digest' }));
}

interface Write { file: string; next: string; outputSha: string }

function checkBeforeApply(a: Args, frozen: FreezeRecord, stageDir: string): BackfillItem[] {
  const digest = currentDigest(frozen);
  if (!a.digest || a.digest !== digest || digest !== frozen.freeze_digest) fail('--digest, the digest recomputed from the freeze items and the stored freeze_digest are not all equal; refusing to write');
  if (!frozen.fidelity_review || frozen.fidelity_review.digest !== digest) fail('The freeze has no fidelity_review for this digest; refusing to write');
  if (/^(wrong|fail|reject)/i.test(frozen.fidelity_review.verdict)) fail('The fidelity_review verdict is a rejection; exclude the rejected files or fix them first');
  const ok = frozen.items.filter(i => i.status === 'ok' && i.outputSha && !frozen.excluded.includes(i.file));
  const allowed = new Set(frozen.items.filter(i => i.status === 'ok').map(i => i.file));
  const stray = fs.readdirSync(stageDir).filter(f => !allowed.has(f));
  if (stray.length > 0) fail(`The stage directory holds files that are not completed items of the freeze: ${stray.slice(0, 3).join(', ')}`);
  return ok;
}

/** Every completed debate whose current input sha no longer matches the freeze, each with a WARN: it must go to `exclude` or a re-run. */
export function changedSinceFreeze(debatesDir: string, ok: readonly BackfillItem[]): string[] {
  const changed = ok.filter(i => lfSha(fs.readFileSync(path.join(debatesDir, i.file), 'utf8')) !== i.inputSha).map(i => i.file);
  for (const f of changed) console.error(`WARN ${f}: the debate changed since the freeze (input sha256 differs); refusing it`);
  return changed;
}

function collectWrites(a: Args, ok: readonly BackfillItem[], stageDir: string): Write[] {
  return ok.map(i => {
    const old = fs.readFileSync(path.join(a.debatesDir, i.file), 'utf8');
    const next = fs.readFileSync(path.join(stageDir, i.file), 'utf8');
    if (lfSha(next) !== i.outputSha) fail(`${i.file}: the staged file differs from the freeze (output sha256); nothing written`);
    const c = verifyInsertion(old, next);
    if (!c.ok) fail(`${i.file}: ${c.problems.join(' | ')}`);
    return { file: i.file, next, outputSha: i.outputSha! };
  });
}

/** apply writes only when a byte-intact backup holds every file it will change, and each file still equals its backup (so a restore is exact). */
function assertBackupCovers(a: Args, ok: readonly BackfillItem[]): void {
  const dir = a.backupDir ?? fail('apply needs --backup-dir (run backup first)');
  const m = checkBackup(dir);
  const byFile = new Map(m.entries.map(e => [e.file, e]));
  for (const i of ok) {
    const e = byFile.get(i.file) ?? fail(`${i.file}: not in the backup; run backup first`);
    if (rawSha(fs.readFileSync(path.join(a.debatesDir, i.file))) !== e.rawSha256) fail(`${i.file}: the debate no longer equals its backup (it changed); run refresh, run, backup again`);
  }
}

export function apply(a: Args): void {
  const stageDir = a.stageDir ?? fail('Missing --stage-dir');
  const frozen = loadFreeze(a.freeze);
  const ok = checkBeforeApply(a, frozen, stageDir);
  const changed = changedSinceFreeze(a.debatesDir, ok);
  if (changed.length > 0) fail(`${changed.length} debate(s) changed since the freeze (input sha256 differs): ${changed.join(', ')}. Nothing written: exclude them (new digest, new review and go) or refresh and re-run.`);
  assertBackupCovers(a, ok);
  const writes = collectWrites(a, ok, stageDir);
  for (const w of writes) fs.writeFileSync(path.join(a.debatesDir, w.file), w.next);
  for (const w of writes) { // the bytes actually on disk, not the staged copy
    if (lfSha(fs.readFileSync(path.join(a.debatesDir, w.file), 'utf8')) !== w.outputSha) fail(`${w.file}: written bytes differ from the freeze; revert the data branch`);
  }
  console.log(JSON.stringify({ mode: 'apply', written: writes.length }));
}

/** The committed blob of a debate at `ref` (LF as git stores it under text=auto), for the recount after the data PR is committed. */
function committedBlob(dataRoot: string, ref: string, file: string): string {
  return execFileSync('git', ['-C', dataRoot, 'show', `${ref}:debates/${file}`], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
}

export function verify(a: Args): void {
  const frozen = loadFreeze(a.freeze);
  const bad: string[] = [];
  const dataRoot = path.dirname(a.debatesDir);
  for (const i of frozen.items.filter(x => x.status === 'ok' && x.outputSha && !frozen.excluded.includes(x.file))) {
    const text = fs.readFileSync(path.join(a.debatesDir, i.file), 'utf8');
    if (lfSha(text) !== i.outputSha) bad.push(`${i.file}: working-tree sha256 (LF form) differs from the freeze`);
    else if (!validateDebateGlossary((JSON.parse(text) as { glossary: unknown }).glossary).ok) bad.push(`${i.file}: glossary invalid`);
    if (a.ref && lfSha(committedBlob(dataRoot, a.ref, i.file)) !== i.outputSha) bad.push(`${i.file}: committed blob at ${a.ref} differs from the freeze`);
  }
  if (currentDigest(frozen) !== frozen.freeze_digest) bad.push('freeze_digest does not match the items');
  console.log(JSON.stringify({ mode: 'verify', hash_form: frozen.hash_form, ref: a.ref ?? null, checked: frozen.items.filter(i => i.status === 'ok').length - frozen.excluded.length, problems: bad }, null, 1));
  if (bad.length > 0) process.exitCode = 5;
}

// ── refresh, backup, restore (TL rulings, t/1535#19-#21) ───

/** A debate saved by the live app after the freeze: its earlier outcome is superseded, its input sha re-read, its staged output removed. A re-run then processes it. */
export function refresh(a: Args): void {
  const stageDir = a.stageDir ?? fail('Missing --stage-dir');
  const frozen = loadFreeze(a.freeze);
  const ledger = fileLedger(ledgerFile(a.freeze));
  const stale: string[] = [];
  const items = frozen.items.map(i => {
    const target = path.join(a.debatesDir, i.file);
    if (!fs.existsSync(target)) return i;
    const nowSha = lfSha(fs.readFileSync(target, 'utf8'));
    if (nowSha === i.inputSha || (i.status !== 'ok' && i.status !== 'no_terms')) return i;
    stale.push(i.file);
    ledger.append({ file: i.file, ts: new Date().toISOString(), outcome: 'superseded', attempt: false, costUsd: 0, reason: `input changed after the freeze (${i.inputSha.slice(0, 8)} -> ${nowSha.slice(0, 8)})` });
    fs.rmSync(path.join(stageDir, i.file), { force: true });
    return { file: i.file, status: 'not_run' as const, inputSha: nowSha };
  });
  saveFreeze(a.freeze, { ...frozen, items, fidelity_review: null, freeze_digest: undefined });
  console.log(JSON.stringify({ mode: 'refresh', stale, note: 'run again over this freeze: only these are processed; review cleared, digest recomputed by run' }, null, 1));
}

interface BackupEntry { file: string; rawSha256: string; lfSha: string }
interface BackupManifest { created_at: string; freeze_digest?: string; entries: BackupEntry[] }

const rawSha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const MANIFEST = 'backup-manifest.json';

export function assertDurable(dir: string): void {
  const resolved = path.resolve(dir).toLowerCase().replace(/\\/g, '/');
  const tmp = os.tmpdir().toLowerCase().replace(/\\/g, '/');
  if (resolved.startsWith(tmp) || resolved.startsWith('c:/tmp')) fail(`${dir} is a temp location; the backup must be outside temp (a rollback depends on it)`);
}

/** Dated byte copies of the originals that apply will change, with a manifest and a KEEP note. */
export function backup(a: Args): void {
  const dir = a.backupDir ?? fail('Missing --backup-dir');
  if (!a.allowTempBackup) assertDurable(dir);
  const frozen = loadFreeze(a.freeze);
  const ok = frozen.items.filter(i => i.status === 'ok' && i.outputSha && !frozen.excluded.includes(i.file));
  fs.mkdirSync(dir, { recursive: true });
  const entries: BackupEntry[] = [];
  for (const i of ok) {
    const raw = fs.readFileSync(path.join(a.debatesDir, i.file));
    if (lfSha(raw.toString('utf8')) !== i.inputSha) fail(`${i.file}: changed since the freeze; run refresh, then run, before backing up`);
    fs.writeFileSync(path.join(dir, i.file), raw);
    entries.push({ file: i.file, rawSha256: rawSha(raw), lfSha: i.inputSha });
  }
  const manifest: BackupManifest = { created_at: new Date().toISOString(), freeze_digest: frozen.freeze_digest, entries };
  fs.writeFileSync(path.join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'KEEP.txt'), `KEEP. Originals of ${entries.length} debates before the t/1535 glossary backfill (freeze digest ${frozen.freeze_digest}). Delete only after the PI says the backfill is accepted. Restore: glossaryBackfillCli restore --backup-dir <this dir> --debates-dir <debates>.\n`);
  console.log(JSON.stringify({ mode: 'backup', dir, files: entries.length }));
}

function loadManifest(dir: string): BackupManifest { return JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8')) as BackupManifest; }

/** Every backup entry must be byte-intact. Returns the manifest. */
export function checkBackup(dir: string): BackupManifest {
  const m = loadManifest(dir);
  for (const e of m.entries) {
    const raw = fs.readFileSync(path.join(dir, e.file));
    if (rawSha(raw) !== e.rawSha256) fail(`${e.file}: the backup copy is damaged (sha256 differs from its manifest)`);
  }
  return m;
}

/** Put the backed-up originals back (all, or `--files`), re-checking each one's sha afterwards. Rollback. */
export function restore(a: Args): void {
  const dir = a.backupDir ?? fail('Missing --backup-dir');
  const m = checkBackup(dir);
  const pick = a.files.length > 0 ? m.entries.filter(e => a.files.includes(e.file)) : m.entries;
  if (pick.length === 0) fail('No backup entry matches --files');
  for (const e of pick) {
    fs.writeFileSync(path.join(a.debatesDir, e.file), fs.readFileSync(path.join(dir, e.file)));
    if (rawSha(fs.readFileSync(path.join(a.debatesDir, e.file))) !== e.rawSha256) fail(`${e.file}: restored bytes differ from the backup`);
  }
  console.log(JSON.stringify({ mode: 'restore', restored: pick.map(e => e.file) }));
}

// ── curate: reviewer removals and definition edits (CL t/1535#21) ───

export interface CurationSpec {
  remove: { file: string; id: string; reason?: string }[];
  edit: { file: string; id: string; definition: string; reason?: string }[];
  /** Aliases to drop from a term (an alias that means something else mis-links plain text). */
  dropAlias?: { file: string; id: string; alias: string; reason?: string }[];
}

/**
 * Apply a reviewer's removals and definition edits to the staged outputs: each affected staged file is rebuilt from the
 * ORIGINAL debate text (same insertion rule), re-verified, and its output sha updated. A debate left with no terms drops out
 * of the digest (status no_terms, staged file removed). The change is recorded in the freeze; the digest is recomputed and the
 * review cleared, so a new review and a new go name the new digest.
 */
export function curate(a: Args): void {
  const stageDir = a.stageDir ?? fail('Missing --stage-dir');
  const spec = JSON.parse(fs.readFileSync(a.specFile ?? fail('Missing --spec'), 'utf8')) as CurationSpec;
  const frozen = loadFreeze(a.freeze);
  const files = [...new Set([...spec.remove, ...spec.edit, ...(spec.dropAlias ?? [])].map(x => x.file))];
  const log: { file: string; id: string; action: string; detail: string }[] = [];
  let items = frozen.items;
  for (const file of files) {
    const item = items.find(i => i.file === file && i.status === 'ok') ?? fail(`${file}: not a completed item of the freeze`);
    const original = fs.readFileSync(path.join(a.debatesDir, file), 'utf8');
    if (lfSha(original) !== item.inputSha) fail(`${file}: changed since the freeze; run refresh and run first`);
    const g = (JSON.parse(fs.readFileSync(path.join(stageDir, file), 'utf8')) as { glossary: DebateGlossary }).glossary;
    for (const r of spec.remove.filter(x => x.file === file)) {
      if (!g.entries.some(e => e.id === r.id)) fail(`${file}: no term ${r.id} to remove`);
      g.entries = g.entries.filter(e => e.id !== r.id);
      log.push({ file, id: r.id, action: 'remove', detail: r.reason ?? '' });
    }
    for (const e of spec.edit.filter(x => x.file === file)) {
      const entry = g.entries.find(x => x.id === e.id) ?? fail(`${file}: no term ${e.id} to edit`);
      log.push({ file, id: e.id, action: 'edit', detail: `${entry.definition} => ${e.definition}` });
      entry.definition = e.definition;
    }
    dropAliases(g, spec.dropAlias?.filter(x => x.file === file) ?? [], original, file, log);
    items = items.map(i => (i.file === file ? reCurated(i, g, original, stageDir) : i));
  }
  const next: FreezeRecord = { ...frozen, items, fidelity_review: null, curation: [...(frozen.curation ?? []), ...log] };
  next.freeze_digest = currentDigest(next);
  saveFreeze(a.freeze, next);
  console.log(JSON.stringify({ mode: 'curate', changed: files.length, log: log.length, freeze_digest: next.freeze_digest, note: 'review cleared; reviewer re-reads the changed set; new go names the new digest' }, null, 1));
}

/** Drop the named aliases, then re-ground each touched term (first_turn comes from the earliest surviving surface); a term no longer found in the transcript is removed. */
function dropAliases(g: DebateGlossary, drops: NonNullable<CurationSpec['dropAlias']>, originalText: string, file: string, log: { file: string; id: string; action: string; detail: string }[]): void {
  if (drops.length === 0) return;
  const doc = JSON.parse(originalText) as { transcript: { content?: unknown }[] };
  const turns = doc.transcript.map(e => squash(String(e.content ?? '')));
  for (const x of drops) {
    const entry = g.entries.find(e => e.id === x.id) ?? fail(`${file}: no term ${x.id} to drop an alias from`);
    const before = entry.aliases.length;
    entry.aliases = entry.aliases.filter(a => a.trim().toLowerCase() !== x.alias.trim().toLowerCase());
    if (entry.aliases.length === before) fail(`${file}: ${x.id} has no alias '${x.alias}'`);
    log.push({ file, id: x.id, action: 'drop-alias', detail: x.alias });
    const reason = checkGrounding(entry, turns);
    if (reason) { g.entries = g.entries.filter(e => e.id !== x.id); log.push({ file, id: x.id, action: 'remove', detail: `after dropping '${x.alias}': ${reason}` }); }
  }
}

/** The item after curation: rebuilt staged output, or no_terms when nothing is left. */
function reCurated(item: BackfillItem, g: DebateGlossary, original: string, stageDir: string): BackfillItem {
  if (g.entries.length === 0) {
    fs.rmSync(path.join(stageDir, item.file), { force: true });
    return { file: item.file, status: 'no_terms', inputSha: item.inputSha, dropped: item.dropped, entries: 0 };
  }
  const ins = insertGlossary(original, g);
  if (!ins.ok) fail(`${item.file}: ${ins.reason}`);
  const check = verifyInsertion(original, ins.text);
  if (!check.ok) fail(`${item.file}: ${check.problems.join(' | ')}`);
  fs.writeFileSync(path.join(stageDir, item.file), ins.text);
  return { ...item, outputSha: lfSha(ins.text), entries: g.entries.length };
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  const needsDir = ['dry-run', 'run', 'apply', 'verify', 'refresh', 'backup', 'restore', 'curate'].includes(a.mode);
  if (needsDir && !a.debatesDir) fail('Missing --debates-dir');
  if (a.mode === 'dry-run') dryRun(a);
  else if (a.mode === 'run') await run(a);
  else if (a.mode === 'review') review(a);
  else if (a.mode === 'exclude') exclude(a);
  else if (a.mode === 'apply') apply(a);
  else if (a.mode === 'verify') verify(a);
  else if (a.mode === 'refresh') refresh(a);
  else if (a.mode === 'curate') curate(a);
  else if (a.mode === 'backup') backup(a);
  else if (a.mode === 'restore') restore(a);
  else fail('Mode must be dry-run, run, review, exclude, refresh, curate, backup, apply, verify or restore');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(err => { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); });
}
