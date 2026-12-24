// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2244: the lead-image backfill of PUBLISHED community debates (PI 2026-12-16 "do the backfill"; D-183 (a): no AI call, so $0.00 of the $0.40 share).
 * Pure logic over injected reads, a pick and writes, on the shared core (dataMutationCore.ts); the CLI wires the community store, the guarded fetch and the out-dir.
 *
 * A published debate with a title and no `lead_image` is a target. The dry run picks an image for it exactly as the live trigger does
 * (lib/debate/leadImagePick.ts: a title-term search of Openverse, nothing decoded, no model), keeps the picked bytes in the private out-dir, and plans ONE change per debate:
 * the item gains a `lead_image` key (nothing else in the file changes: `onlyLeadImageAdded`). The plan hash binds the image's sha256, so apply refuses any other bytes.
 * Community's rule (p/79#20): only `lead_image` is carried on a published item, so a debate with no match or a failed fetch gets NO attempt record; it is listed
 * in the dry run and a later run searches it again.
 * Apply uploads the image under `debate-<communityId>.lead.<ext>`, then writes the item conditionally on the text it just read; a lost write deletes the image just uploaded.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { assertStorableLeadImage, pickAndStoreLeadImage, type PickResult, type LeadImageFetch, type PickDeps } from '../../../../lib/debate/leadImagePick.js';
import { validateLeadImage, leadImageBlobKey, type LeadImage } from '../../../../lib/debate/leadImage.js';
import {
  sha256, sha256Bytes, planHashOf, assertNoAiSpend, assertAiSpendWithinCap, aiSpendLine, applyEntries,
  type CorePlanEntry, type SpendReading, type BackupDir, type CoreApplyResult,
} from './dataMutationCore.js';
import { estimateInputTokens, type SpendMeter } from './debateTitleBackfill.js';
import { isCommunitySidecarId } from '../community/debateItemFile.js';

function fail(problem: string): never {
  throw new ActionableError({ goal: 'Backfill community lead images', problem, location: 'server/storage/leadImageBackfill.ts', nextSteps: ['Nothing was written. Fix the input and run again.'] });
}

export type SkipReason = 'unparseable' | 'not_roundtrip' | 'not_a_debate' | 'has_lead_image' | 'no_title' | 'id_mismatch';
export type SourceType = 'url' | 'document' | 'topic' | 'other';

export interface Serialization { bom: string; trailingNewline: boolean }

/** Parses `raw` and proves JSON.stringify(x, null, 2) (how the community writers store an item) reproduces it byte for byte. Null when it does not. */
export function parseRoundTrippable(raw: string): { data: Record<string, unknown>; ser: Serialization } | null {
  const bom = raw.startsWith('﻿') ? '﻿' : '';
  const body = raw.slice(bom.length);
  let data: unknown;
  try { data = JSON.parse(body); } catch { /* telemetry — silent by design: an unparseable file is classified and counted as a skip */ return null; }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const trailingNewline = body.endsWith('\n');
  return JSON.stringify(data, null, 2) + (trailingNewline ? '\n' : '') === body ? { data: data as Record<string, unknown>, ser: { bom, trailingNewline } } : null;
}

export interface ImageTarget { communityId: string; title: string; sourceType: SourceType }
export type Classification = { kind: 'target'; target: ImageTarget } | { kind: 'skip'; reason: SkipReason };

/** The community id a store key names (`.../debate-<id>.json`), or null. */
export function communityIdOfKey(key: string): string | null {
  const m = /(?:^|[\\/])debate-([A-Za-z0-9_-]+)\.json$/.exec(key);
  return m && !isCommunitySidecarId(m[1]) ? m[1] : null;
}

/** The title the live trigger uses (leadImagePickInput): topic.title, else title, else topic.final, at most 300 characters. */
function titleOf(d: Record<string, unknown>): string | null {
  const topic = d.topic !== null && typeof d.topic === 'object' && !Array.isArray(d.topic) ? d.topic as Record<string, unknown> : {};
  const t = [topic.title, d.title, topic.final].find((x): x is string => typeof x === 'string' && x.trim() !== '');
  return t ? t.trim().slice(0, 300) : null;
}

export function classify(key: string, raw: string): Classification {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) {
    try { JSON.parse(raw.replace(/^﻿/, '')); } catch { /* telemetry — silent by design: counted as 'unparseable' */ return { kind: 'skip', reason: 'unparseable' }; }
    return { kind: 'skip', reason: 'not_roundtrip' };
  }
  const d = parsed.data;
  const id = communityIdOfKey(key);
  if (typeof d.id !== 'string' || d.id === '' || id === null) return { kind: 'skip', reason: 'not_a_debate' };
  if (d.id !== id) return { kind: 'skip', reason: 'id_mismatch' };
  if (d.lead_image !== undefined) return { kind: 'skip', reason: 'has_lead_image' };
  const title = titleOf(d);
  if (!title) return { kind: 'skip', reason: 'no_title' };
  const st = d.source_type;
  return { kind: 'target', target: { communityId: id, title, sourceType: st === 'url' || st === 'document' || st === 'topic' ? st : 'other' } };
}

/** The item with `lead_image` added as its last key and nothing else changed, in the item's own serialization. */
export function applyLeadImage(raw: string, record: LeadImage): string {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) fail('applyLeadImage: the file does not round-trip through the standard serializer');
  if (parsed.data.lead_image !== undefined) fail('applyLeadImage: the item already has a lead_image');
  return parsed.ser.bom + JSON.stringify({ ...parsed.data, lead_image: record }, null, 2) + (parsed.ser.trailingNewline ? '\n' : '');
}

/** True when `after` is `before` plus exactly one new `lead_image` key (every other key equal, in order). Guards apply against a change beyond the one it plans. */
export function onlyLeadImageAdded(before: string, after: string): boolean {
  const a = parseRoundTrippable(before);
  const b = parseRoundTrippable(after);
  if (!a || !b || a.data.lead_image !== undefined || b.data.lead_image === undefined) return false;
  const { lead_image: _added, ...rest } = b.data;
  void _added;
  return JSON.stringify(rest) === JSON.stringify(a.data);
}

// ── The plan ──

export interface ImagePlanEntry extends CorePlanEntry {
  communityId: string;
  sourceType: SourceType;
  /** The stored record, rebuilt by the pick. blob_key is `debate-<communityId>.lead.<ext>`. */
  leadImage: LeadImage;
  /** sha256 of the image bytes (also `bindingSha256`, so the plan hash binds it) and their size. */
  imageSha256: string;
  imageBytes: number;
}

export interface ListedEntry { keySha256: string; communityId: string; outcome: 'no-match' | 'error'; reason: string }

export interface ImagePlan {
  ticket: string;
  store: string;
  /** Debates the phrase path was reached for (the title cascade found nothing), the model calls made for them, and the debates that got a pick through it. */
  phrase: { reached: number; calls: number; picked: number };
  entries: ImagePlanEntry[];
  /** No match, a failed search or download, or a pick that did not validate: listed, never written. */
  listed: ListedEntry[];
  skipCounts: Record<string, number>;
  /** `<sourceType>:<outcome>` -> count, outcome picked | no-match | error. */
  counts: Record<string, number>;
  aiCalls: number;
  aiSpendUsd: number;
  stoppedEarly?: string;
  planSha256: string;
}

export interface PickOutcome extends PickResult {
  /** The bytes the pick would have stored (captured by the dry run's store), when it picked one. */
  bytes?: Uint8Array;
  /** Present only when the phrase path was reached (D-188): 'ok' and 'failed' mean a model call was made, 'disabled' and 'skipped' that none was. */
  phraseCall?: { outcome: 'ok' | 'disabled' | 'skipped' | 'failed'; reason?: string };
}

/** What the metered phrase call needs of the model: its price and caps (the shape `PhraseCallDeps` of lib/debate/leadImagePickWithPhrases.ts takes). */
/**
 * `--deny-image <sha256>` (TL p/50#456): an image a person refused (a poor or sensitive pairing) is never planned again. The pick downloads each ranked candidate through
 * `fetch` and takes the first that passes its checks, so a download that hashes to a denied value is reported as a failed download: the pick moves on to the NEXT
 * candidate of its ranking (and, with none left, the debate is listed as an error, never planned with the refused image). `counter.hits` counts how many it refused.
 */
export function denyImagesByHash(inner: LeadImageFetch, denied: ReadonlySet<string>, counter: { hits: number } = { hits: 0 }): LeadImageFetch {
  if (denied.size === 0) return inner;
  return async (url, opts) => {
    const got = await inner(url, opts);
    if (got.ok && denied.has(sha256Bytes(got.bytes))) { counter.hits++; return { ok: false, reason: 'denied image (refused by --deny-image)' }; }
    return got;
  };
}

/** The `--deny-image` values: each a full 64-hex sha256, deduplicated; anything else stops the run before a search is made. */
export function parseDenyHashes(values: readonly string[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const v of values ?? []) {
    if (!/^[0-9a-f]{64}$/.test(v)) fail(`--deny-image ${v.slice(0, 20)} is not a full lowercase sha256 (64 hex characters)`);
    out.add(v);
  }
  return out;
}

/**
 * `--query-override <keySha256>=<phrase>` (TL t/2244#74): one TL-reviewed photographable phrase (2+ words) for one debate, searched INSTEAD of the title cascade and the
 * model call. Returns the map by full key hash; anything malformed stops the run before a search.
 */
export function parseQueryOverrides(values: readonly string[] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const v of values ?? []) {
    const m = /^([0-9a-f]{64})=(.+)$/.exec(v);
    if (!m) fail('--query-override must be <full lowercase sha256 key hash>=<phrase>');
    const phrase = m[2]!.trim().replace(/\s+/g, ' ');
    if (phrase.length > 80 || phrase.split(' ').length < 2 || /[^\p{L}\p{N} '-]/u.test(phrase)) fail('--query-override phrase must be 2 or more plain words (letters, digits, space, hyphen), at most 80 characters');
    if (out.has(m[1]!)) fail('--query-override names the same key twice');
    out.set(m[1]!, phrase);
  }
  return out;
}

/** A `--query-override` key that matches no stored debate is a typo or a removed debate: stop, never an empty plan with no warning (Quality, #7770). */
export function assertAllSelectedSeen(unseen: ReadonlySet<string>): void {
  if (unseen.size > 0) fail(`${unseen.size} --query-override key hash(es) match no debate in the store (a typo, or a debate that was removed): nothing was planned`);
}

/** The pick for a debate with a `--query-override`: the reviewed phrase is searched ALONE (no title cascade, no model call, no spend); the bytes are captured for the plan. */
export async function pickWithOverride(fetch: LeadImageFetch, input: { debateId: string; title: string }, phrase: string): Promise<PickOutcome> {
  let captured: Uint8Array | undefined;
  const deps: PickDeps = { fetch, store: { write: async (_key, bytes) => { captured = bytes; } }, warn: () => { /* listed in the plan */ } };
  const picked = await pickAndStoreLeadImage(deps, { debateId: input.debateId, title: input.title, phrases: [phrase] });
  return captured ? { ...picked, bytes: captured } : picked;
}

export interface PhraseModel { model: string; pricing: { inputPer1M: number; outputPer1M: number }; maxTokens: number; timeoutMs: number }
export interface ModelReply { text: string; model?: string; usage?: { promptTokens?: number; completionTokens?: number } }

/**
 * The phrase call's `generate`, behind the spend meter (D-188; D-183's $0.40 image share). Before a call the meter refuses one whose worst case would pass the cap
 * (the pick then degrades to the title cascade's no-match, never a failed debate). After a call the provider's usage is charged; a call that threw or reported no
 * usage is charged its worst case, the safe direction (Security p/52#208).
 */
export function meteredGenerate(meter: SpendMeter, m: PhraseModel, call: (prompt: string) => Promise<ModelReply>, share = 'image'): (prompt: string) => Promise<{ text: string; model?: string }> {
  return async (prompt) => {
    const estIn = estimateInputTokens(prompt.length);
    if (!meter.permit(estIn, m.maxTokens)) return fail(`the $${meter.cap.toFixed(2)} ${share} AI share would be passed by the next call (spent $${meter.spent.toFixed(4)}); no call made`);
    let reply: ModelReply;
    try { reply = await call(prompt); } catch (err) { /* telemetry — silent by design: the failed call is charged its worst case and rethrown to the pick, which records a failed phrase call */
      meter.record(undefined, estIn, m.maxTokens); // sent, then failed or timed out: it may still have been billed
      throw err;
    }
    meter.record(reply.usage, estIn, m.maxTokens);
    return { text: reply.text, ...(reply.model !== undefined ? { model: reply.model } : {}) };
  };
}

export interface DryRunDeps {
  files: AsyncIterable<{ key: string; raw: string }>;
  /** One pick for a target; never throws (the pick's contract). Must not store anything: the CLI passes a capturing store. */
  pick: (input: { debateId: string; title: string; keySha256: string }) => Promise<PickOutcome>;
  /** Keeps the picked bytes by sha256 in the private out-dir, for apply. */
  saveImage: (sha256Hex: string, bytes: Uint8Array) => void;
  meter: SpendReading;
  ticket: string;
  store: string;
  /** Pause between picks (Openverse is rate limited). */
  sleep?: (ms: number) => Promise<void>;
  pacingMs?: number;
  /** Stop the run after this many failed fetches in a row (a 429 or an outage), listing the rest as not attempted. Default 3. */
  maxConsecutiveErrors?: number;
  /** Stop after this many targets (a trial run). */
  limit?: number;
  /** Only these items (full key hashes) are looked at; every other item is counted as `not_selected` (a one-debate pick with a query override). */
  onlyKeys?: ReadonlySet<string>;
}

const bump = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1; };

type One = { kind: 'entry'; entry: ImagePlanEntry; phrase?: PickOutcome['phraseCall'] } | { kind: 'listed'; listed: ListedEntry; phrase?: PickOutcome['phraseCall'] };

/** Why a pick cannot be planned (its record does not validate, its bytes are not storable, or the record disagrees with them), or null when it can. */
function pickProblem(out: PickOutcome & { lead_image: LeadImage; bytes: Uint8Array }, communityId: string): string | null {
  if (!validateLeadImage(out.lead_image, communityId).ok) return 'the pick did not validate';
  try { assertStorableLeadImage(out.lead_image.blob_key, out.bytes); } catch { /* telemetry — silent by design: listed by the caller as an error with this reason */ return 'the image is not storable'; }
  if (sha256Bytes(out.bytes) !== out.lead_image.sha256 || out.bytes.length !== out.lead_image.bytes) return 'the record does not match the bytes';
  return null;
}

/** One target: pick, check, keep the bytes, and plan the one change; or list why there is none. */
async function planOne(deps: DryRunDeps, f: { key: string; raw: string }, t: ImageTarget): Promise<One> {
  const keySha256 = sha256(f.key);
  const out = await deps.pick({ debateId: t.communityId, title: t.title, keySha256 });
  if (!out.lead_image || !out.bytes) {
    return { kind: 'listed', phrase: out.phraseCall, listed: { keySha256, communityId: t.communityId, outcome: out.attempt.outcome === 'no-match' ? 'no-match' : 'error', reason: out.attempt.outcome } };
  }
  const problem = pickProblem({ ...out, lead_image: out.lead_image, bytes: out.bytes }, t.communityId);
  if (problem) return { kind: 'listed', phrase: out.phraseCall, listed: { keySha256, communityId: t.communityId, outcome: 'error', reason: problem } };
  const imageSha256 = sha256Bytes(out.bytes);
  deps.saveImage(imageSha256, out.bytes);
  const after = applyLeadImage(f.raw, out.lead_image);
  return { kind: 'entry', phrase: out.phraseCall, entry: {
    keySha256, sha256Before: sha256(f.raw), sha256After: sha256(after), bindingSha256: imageSha256,
    communityId: t.communityId, sourceType: t.sourceType, leadImage: out.lead_image, imageSha256, imageBytes: out.bytes.length,
  } };
}

/** Counts a debate the phrase path was reached for. A call was made on 'ok' or 'failed' (the meter's own count is the one that is charged). */
function tallyPhrase(p: ImagePlan['phrase'], one: One): void {
  if (!one.phrase) return;
  p.reached++;
  if (one.phrase.outcome === 'ok' || one.phrase.outcome === 'failed') p.calls++;
  if (one.kind === 'entry') p.picked++;
}

/** True when a `--query-override` run does not look at this item. */
function notSelected(onlyKeys: ReadonlySet<string> | undefined, key: string): boolean { return onlyKeys !== undefined && !onlyKeys.has(sha256(key)); }

export async function dryRun(deps: DryRunDeps): Promise<ImagePlan> {
  const phrase: ImagePlan['phrase'] = { reached: 0, calls: 0, picked: 0 };
  const entries: ImagePlanEntry[] = [];
  const listed: ListedEntry[] = [];
  const skipCounts: Record<string, number> = {};
  const counts: Record<string, number> = {};
  const maxErrors = deps.maxConsecutiveErrors ?? 3;
  let consecutiveErrors = 0;
  let attempted = 0;
  const unseen = new Set(deps.onlyKeys);
  let stoppedEarly: string | undefined;
  for await (const f of deps.files) {
    unseen.delete(sha256(f.key));
    if (notSelected(deps.onlyKeys, f.key)) { bump(skipCounts, 'not_selected'); continue; }
    const c = classify(f.key, f.raw);
    if (c.kind === 'skip') { bump(skipCounts, c.reason); continue; }
    if (stoppedEarly !== undefined || (deps.limit !== undefined && attempted >= deps.limit)) { bump(skipCounts, 'not_attempted'); continue; }
    if (attempted > 0 && deps.pacingMs && deps.sleep) await deps.sleep(deps.pacingMs);
    attempted++;
    const one = await planOne(deps, f, c.target);
    tallyPhrase(phrase, one);
    if (one.kind === 'entry') { entries.push(one.entry); bump(counts, `${c.target.sourceType}:picked`); consecutiveErrors = 0; continue; }
    listed.push(one.listed);
    bump(counts, `${c.target.sourceType}:${one.listed.outcome}`);
    consecutiveErrors = one.listed.outcome === 'error' ? consecutiveErrors + 1 : 0;
    if (consecutiveErrors >= maxErrors) stoppedEarly = `${consecutiveErrors} failed fetches in a row (rate limit or outage): the rest were not attempted`;
  }
  assertAllSelectedSeen(unseen);
  assertAiSpendWithinCap(deps.meter, 'lead image dry run');
  return {
    ticket: deps.ticket, store: deps.store, phrase, entries, listed, skipCounts, counts, aiCalls: deps.meter.callCount, aiSpendUsd: deps.meter.spent,
    ...(stoppedEarly ? { stoppedEarly } : {}), planSha256: planHashOf(entries),
  };
}

/** The lines the dry run prints (counts only; no title, id or URL). */
export function summaryLines(plan: ImagePlan, meter: SpendReading): string[] {
  const lines = [aiSpendLine(meter), `phrase path: reached ${plan.phrase.reached}, model calls made ${plan.phrase.calls}, picked through it ${plan.phrase.picked}`, `planSha256 ${plan.planSha256}`, `writes ${plan.entries.length}`];
  for (const k of Object.keys(plan.counts).sort()) lines.push(`${k} ${plan.counts[k]}`);
  for (const k of Object.keys(plan.skipCounts).sort()) lines.push(`skipped ${k} ${plan.skipCounts[k]}`);
  if (plan.stoppedEarly) lines.push(`STOPPED EARLY: ${plan.stoppedEarly}`);
  return lines;
}

// ── Apply ──

/**
 * Uploads an image that must not overwrite anything (`upload` fails when the blob exists, with `statusCode` 409 or 412). When the blob already exists and its bytes are
 * EXACTLY the planned ones (a crash between an earlier run's upload and its item write left it), that is success; different bytes refuse the entry.
 */
export async function uploadOrAcceptOrphan(
  upload: () => Promise<{ etag?: string } | void>, readExisting: () => Promise<Uint8Array | null>, planned: Uint8Array,
): Promise<{ how: 'uploaded' | 'orphan_accepted'; etag?: string }> {
  try { const r = await upload(); return { how: 'uploaded', ...(r && r.etag ? { etag: r.etag } : {}) }; } catch (err) { /* telemetry — silent by design: a 409 or 412 is the expected 'already exists'; any other error is rethrown below */
    const status = (err as { statusCode?: number } | null)?.statusCode;
    if (status !== 409 && status !== 412) throw err;
    const existing = await readExisting();
    if (existing !== null && sha256Bytes(existing) === sha256Bytes(planned)) return { how: 'orphan_accepted' };
    return fail('the image blob already exists with different bytes (not the planned ones): remove it by hand, then run apply again');
  }
}

/**
 * Rollback's image delete (t/2244#19): the blob is deleted ONLY if it still holds the planned bytes, and only if it is still the version just read (`etag`).
 * A missing blob is fine (nothing to delete). Other bytes (someone replaced the image) are left alone and the call throws, so the key is listed as a failed
 * image delete. `read` returns the blob's bytes and etag, or null when it is not there.
 */
export async function deleteImageIfPlanned(
  read: () => Promise<{ bytes: Uint8Array; etag?: string } | null>, remove: (etag?: string) => Promise<void>, plannedSha256: string,
): Promise<'deleted' | 'absent'> {
  const cur = await read();
  if (cur === null) return 'absent';
  if (sha256Bytes(cur.bytes) !== plannedSha256) return fail('the image blob does not hold the planned bytes (it was replaced): not deleted, left for a person to look at');
  await remove(cur.etag);
  return 'deleted';
}

export interface ApplyDeps {
  plan: ImagePlan;
  expectSha256: string;
  frozenSha256: string;
  go: string;
  exclude?: readonly string[];
  /** A canary: apply only these entries of the plan (full key hashes). */
  only?: readonly string[];
  files: AsyncIterable<{ key: string; raw: string }>;
  /** Writes `next` over the item only if it still equals `expectedRaw` (compare and swap); false on a conflict. */
  write: (key: string, expectedRaw: string, next: string) => Promise<boolean>;
  backups: BackupDir;
  /** The bytes the dry run kept for this sha256 (private out-dir), or null. */
  loadImage: (sha256Hex: string) => Uint8Array | null;
  /** Stores the image under its community key (`debate-<communityId>.lead.<ext>`) beside the items. */
  putImage: (entry: ImagePlanEntry, bytes: Uint8Array) => Promise<{ how: 'uploaded' | 'orphan_accepted'; etag?: string }>;
  /** Deletes an image this run uploaded, only if it is still the version this run wrote (`etag`); throws when it is not. */
  deleteImage: (blobKey: string, etag?: string) => Promise<void>;
  meter: SpendReading;
}

/**
 * The signed hash must reach the bytes that are uploaded (TL review of #7671): the kept file's sha256, the entry's `imageSha256`, its `bindingSha256` (what the plan
 * hash covers) and the record's own `sha256` are one value, and the length, the record's `bytes` and the key (this community id, this content type) agree. An edited
 * plan file or a swapped image in the out-dir fails here, before anything is uploaded.
 */
export function assertEntryBindsBytes(e: ImagePlanEntry, bytes: Uint8Array | null): void {
  if (!bytes) fail('apply: the kept image is missing from the out-dir');
  const sha = sha256Bytes(bytes);
  if (sha !== e.imageSha256 || sha !== e.bindingSha256 || sha !== e.leadImage.sha256) fail('apply: the kept image does not match the signed hash (image, binding and record hashes must be one value)');
  if (bytes.length !== e.imageBytes || bytes.length !== e.leadImage.bytes) fail('apply: the kept image size does not match the plan');
  if (e.leadImage.blob_key !== leadImageBlobKey(e.communityId, e.leadImage.content_type) || !validateLeadImage(e.leadImage, e.communityId).ok) fail('apply: the planned record is not this community debate\'s own');
}

export async function apply(deps: ApplyDeps): Promise<CoreApplyResult> {
  assertNoAiSpend(deps.meter, 'lead image apply (before)');
  const uploaded = new Map<string, string | undefined>(); // keySha256 -> etag, for every entry whose image THIS run really uploaded (an accepted orphan is not ours to delete)
  const res = await applyEntries<ImagePlanEntry>({
    entries: deps.plan.entries, planSha256: deps.plan.planSha256, expectSha256: deps.expectSha256, frozenSha256: deps.frozenSha256, go: deps.go,
    ...(deps.exclude ? { exclude: deps.exclude } : {}), ...(deps.only ? { only: deps.only } : {}), files: deps.files, write: deps.write, backups: deps.backups,
    prepare: async (e, current) => {
      const bytes = deps.loadImage(e.imageSha256);
      assertEntryBindsBytes(e, bytes);
      assertStorableLeadImage(e.leadImage.blob_key, bytes!);
      const next = applyLeadImage(current, e.leadImage);
      if (!onlyLeadImageAdded(current, next)) fail('apply: the change is more than the lead_image key');
      const put = await deps.putImage(e, bytes!);
      if (put.how === 'uploaded') uploaded.set(e.keySha256, put.etag);
      return next;
    },
    undoPrepare: async (e) => { if (uploaded.has(e.keySha256)) await deps.deleteImage(e.leadImage.blob_key, uploaded.get(e.keySha256)); },
  });
  assertNoAiSpend(deps.meter, 'lead image apply (after)');
  return res;
}
