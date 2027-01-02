// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'fs';
import path from 'path';

import { resolveDataPath, PROJECT_ROOT } from './fileIO.js';
import { harvestDebateTestedForSession, type HarvestableSession } from '../../../lib/debate/harvestOnSave.js';
import { assertSafeId, isSafeId } from '../../../lib/electron-shared/safeId.js';
import { isDebateSidecarFile } from '../../../lib/debate/debateSidecarFiles.js';
import { extractCalibrationData, appendCalibrationLog } from '../../../lib/debate/calibrationLogger.js';
import { topicRevisionFor } from '../../../lib/debate/personaResolverNode.js';
import { safeSerialize } from '../../../lib/debate/persistence.js';
import { createDebateFiles, writeHeldFile } from './debateFiles.js';
import { isPackPathRefusal } from './packDataFiles.js';
import { assertTopicServed, servedTopic } from './servedTopic.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { SERVER_OWNED_DEBATE_FIELDS, keepStoredServerOwnedFields } from '../../../lib/debate/serverOwnedFields.js';
import { campsFromTranscriptIn, type DebateCamp } from '../../../lib/debate/debateCamps.js';
import { normalizeDebateOrigin } from '../../../lib/debate/types/session.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { loadGlossaryFile, saveGlossaryFile } from './debateGlossaryIO.js';
import type { LoadedDebateGlossary, SavedDebateGlossary } from './debateGlossaryTypes.js';
import type { CampSlice } from '../../../lib/debate/campSlice.js';
import { draftListSummary, type DraftListSummary } from '../../../lib/debate/draftTest/listSummary.js';

const DEBATES_DIR = resolveDataPath('debates');
const INDEX_PATH = path.join(DEBATES_DIR, '.debate-index.json');
const files = createDebateFiles(DEBATES_DIR); // t/3217: every debate file is read, written and removed through this

// ── Per-id read/write serialization (t/3415) ────────────────────────────
// Same-process self-lock: an in-flight async read (loadDebateSession, or a
// listDebateSessions per-file read) can still hold an open OS handle on a
// debate's .json file — via the libuv threadpool — at the exact moment a
// separate, later IPC call's saveDebateSession fires its rename-replace.
// Windows denies the rename (EPERM) unless the open handle carries
// FILE_SHARE_DELETE, which Node's fs paths don't set. Chaining a per-id
// promise queue here closes that window at the single choke point every
// renderer save/load call funnels through — this module. Different ids
// never block each other; contention (an op actually waiting on a prior one
// for the SAME id) is flight-recorded so the window's frequency stays
// observable rather than silently absorbed.
const idLocks = new Map<string, Promise<unknown>>();

function withIdLock<T>(id: string, op: 'read' | 'write', fn: () => Promise<T>): Promise<T> {
  const prior = idLocks.get(id);
  const contended = prior !== undefined;
  const run: Promise<T> = (prior ?? Promise.resolve()).catch(() => undefined).then(() => {
    if (contended) {
      getGlobalRecorder()?.record({
        type: 'io.contention', component: 'debateIO', level: 'info',
        message: `debate ${id}: ${op} waited for an in-flight operation on the same id`,
        data: { debate_id: id, op },
      });
    }
    return fn();
  });
  const tracked = run.catch(() => undefined);
  idLocks.set(id, tracked);
  void tracked.finally(() => {
    if (idLocks.get(id) === tracked) idLocks.delete(id);
  });
  return run;
}

export interface DebateSessionSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  phase: string;
  topic_text?: string;
  model?: string;
  turn_count?: number;
  /** t/1311 (t/1306): the camps that spoke, in the order acc, saf, skp. Absent = unknown (an index entry from before v2); [] = no camp spoke. */
  camps?: DebateCamp[];
  /** Set only for Ask a Question debates (t/4678) — drives the "Question" badge in My Debates. */
  origin_mode?: 'inquiry';
  /** inquiry-only: the inquiry job/result id, for the back-link to the question. */
  inquiry_id?: string;
  /** Set only for a draft test (t/4021): counts for its list row, never draft text. */
  draft?: DraftListSummary;
}

interface IndexEntry {
  mtimeMs: number;
  summary: DebateSessionSummary;
}

interface DebateIndex {
  v: 3; // t/1311: 1 -> 2 so cached summaries rebuild with `camps`; t/4021: 3 so draft tests get their counts
  entries: Record<string, IndexEntry>;
}

function debateFilePath(id: string): string {
  assertSafeId(id, 'debate id');
  return path.join(DEBATES_DIR, `debate-${id}.json`);
}

function loadIndex(): DebateIndex {
  try {
    const raw = files.read(INDEX_PATH).toString('utf-8');
    const parsed = JSON.parse(raw);
    if (parsed?.v === 3) return parsed;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message: 'Debate index missing or corrupt — rebuilding', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
  }
  return { v: 3, entries: {} };
}

function saveIndex(index: DebateIndex): void {
  try {
    files.write(INDEX_PATH, JSON.stringify(index), fs.renameSync);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message: 'Debate index write failed', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
  }
}

/** t/4679/t/4682: only Ask a Question debates get origin_mode/inquiry_id — every other
 *  summary's shape stays byte-identical to today. Mirrors lib/debate/debateIndex.ts's
 *  extractInquiryFields (this module keeps its own local summary/index, so needs its own copy). */
function extractInquiryFields(data: Record<string, unknown>): Pick<DebateSessionSummary, 'origin_mode' | 'inquiry_id'> {
  const normalizedOrigin = normalizeDebateOrigin(data.origin, data.inquiryJobId);
  if (normalizedOrigin?.mode !== 'inquiry') return {};
  return normalizedOrigin.inquiry_id
    ? { origin_mode: 'inquiry', inquiry_id: normalizedOrigin.inquiry_id }
    : { origin_mode: 'inquiry' };
}

function extractSummary(data: Record<string, unknown>): DebateSessionSummary {
  const transcript = Array.isArray(data.transcript) ? data.transcript : [];
  const topic = data.topic as { final?: string; original?: string } | undefined;
  const rawTitle = data.title;
  const titleStr = typeof rawTitle === 'string' ? rawTitle : undefined;
  if (rawTitle !== undefined && rawTitle !== null && typeof rawTitle !== 'string') {
    // `as string` cast (t/2334) silences TS but doesn't coerce at runtime — log so FR shows the corruption
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'debateIO', level: 'warn',
      message: 'extractSummary: title is not a string — falling back to topic (t/2334)',
      data: { id: data.id as string, title_type: typeof rawTitle, title_keys: Object.keys(rawTitle as object) },
    });
  }
  return {
    id: data.id as string,
    title: titleStr || topic?.final || topic?.original || 'Untitled',
    created_at: data.created_at as string,
    updated_at: data.updated_at as string,
    phase: data.phase as string,
    topic_text: topic?.final ?? topic?.original ?? '',
    model: data.debate_model as string | undefined,
    turn_count: transcript.filter((t: { type?: string }) => t.type === 'statement' || t.type === 'opening').length,
    camps: campsFromTranscriptIn(servedTopic().ctx, transcript) as DebateCamp[], // t/3265: a topic's own prefixes; DebateCamp names only the AI topic's
    ...extractInquiryFields(data),
    draft: draftListSummary(data.draft_test),
  };
}

function updateIndexEntry(index: DebateIndex, id: string, session: Record<string, unknown>): void {
  const filename = `debate-${id}.json`;
  const filePath = debateFilePath(id);
  try {
    const stat = statDebateFile(filePath);
    index.entries[filename] = { mtimeMs: stat.mtimeMs, summary: extractSummary(session) };
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message: `Stat failed for debate file ${id}`, error: { name: (err as Error).name ?? 'Error', message: String(err) } });
  }
}

/** fs.statSync through the safe path: a missing file throws, as does a link that leaves the topic folder. */
function statDebateFile(filePath: string): fs.Stats {
  return fs.statSync(files.realPath(filePath) ?? filePath);
}

/** t/2996: run diagnostics sit beside debates and are never debates. */
const isDiagnosticsFile = (f: string): boolean => f.endsWith('-diagnostics.json');

/** The CLI's debate outputs in cli-runs (where `Invoke-AITDebate` writes). */
function cliRunsDebateFiles(): string[] {
  const cliRunsDir = path.join(DEBATES_DIR, 'cli-runs');
  return (files.list(cliRunsDir) ?? [])
    .filter(f => f.endsWith('.json') && !isDebateSidecarFile(f) && !isDiagnosticsFile(f) && (f.startsWith('debate-') || f.endsWith('-debate.json')))
    .map(f => path.join(cliRunsDir, f));
}

/** t/3011: CLI output written straight into DEBATES_DIR ({slug}-debate.json, no outputDir) that holds `id`. Not copied by the listing
 *  here, but the shared scan reads it. These files are large, so only one whose raw text holds the id is parsed. */
function topLevelCliSources(id: string): string[] {
  return (files.list(DEBATES_DIR) ?? [])
    .filter(f => f.endsWith('-debate.json') && !f.startsWith('debate-'))
    .map(f => path.join(DEBATES_DIR, f))
    .filter(src => cliSourceHasId(src, id));
}

function cliSourceHasId(src: string, id: string): boolean {
  try {
    const raw = files.read(src).toString('utf-8');
    return raw.includes(id) && (JSON.parse(raw) as { id?: unknown } | null)?.id === id;
  } catch (err) {
    const message = consoleWarnCliRuns(`${path.basename(src)} left alone at delete: it could not be read as JSON`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return false;
  }
}

/** The source's debate id, or null (with a WARN) when the file is unreadable or has no safe id. */
function cliRunsDebateId(src: string): string | null {
  try {
    const id = (JSON.parse(files.read(src).toString('utf-8')) as { id?: unknown } | null)?.id;
    if (typeof id === 'string' && isSafeId(id)) return id;
    warnCliRuns(`${path.basename(src)} left alone: it has no safe debate id`);
  } catch (err) {
    const message = consoleWarnCliRuns(`${path.basename(src)} left alone: it could not be read as JSON`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
  return null;
}

/** t/3011: listing never moves or removes a CLI file. It copies each debate into DEBATES_DIR once, onto a free name. Rare + sync. */
function copyCliRunsDebates(): void {
  for (const src of cliRunsDebateFiles()) {
    const id = cliRunsDebateId(src);
    if (id === null) continue;
    const dest = path.join(DEBATES_DIR, `debate-${id}.json`);
    if (files.exists(dest)) continue; // the normal case after the first listing
    try {
      files.write(dest, files.read(src), fs.renameSync);
    } catch (err) {
      const message = consoleWarnCliRuns(`${path.basename(src)} could not be copied to debate-${id}.json`);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    }
  }
}

/** t/3011: a deleted debate's CLI sources go too, or the next listing brings it back. A failed removal throws, so the delete fails. */
function removeCliRunsSources(id: string): void {
  const inCliRuns = cliRunsDebateFiles().filter(src => cliRunsDebateId(src) === id);
  for (const src of [...inCliRuns, ...topLevelCliSources(id)]) files.remove(src);
}

/** File names only, never contents. A catch records its own error (ADR-003). */
function consoleWarnCliRuns(what: string): string {
  const message = `cli-runs: ${what}`;
  console.warn(`WARN debateIO: ${message}`);
  return message;
}

function warnCliRuns(what: string): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message: consoleWarnCliRuns(what) });
}

/** Compute the debate-specific loss context (run_id, turn_count, preserved .tmp path) for
 *  an enriched save-failure error (t/1638). Extracted from saveDebateSession (t/1914); the
 *  record() + throw stay IN the catch so ADR-003's AST rule sees the recording site. */
function computeSaveLossContext(session: unknown, filePath: string): { runId: string; turnCount: number; tmpPath: string } {
  const tmpPath = `${filePath}.tmp`;
  const runId = (session as { run_id?: string }).run_id ?? 'unknown';
  const transcript = Array.isArray((session as { transcript?: unknown }).transcript)
    ? ((session as { transcript: { type?: string }[] }).transcript)
    : [];
  const turnCount = transcript.filter(t => t.type === 'statement' || t.type === 'opening').length;
  return { runId, turnCount, tmpPath };
}

/** Async, so a large debate does not block the main process; the path is checked first. */
async function readDebateFile(filePath: string): Promise<string> {
  return fs.promises.readFile(files.realPath(filePath) ?? filePath, 'utf-8');
}

export async function listDebateSessions(): Promise<DebateSessionSummary[]> {
  if (!files.exists(DEBATES_DIR)) return [];

  copyCliRunsDebates();

  const index = loadIndex();
  const nextIndex: DebateIndex = { v: 3, entries: {} };
  const summaries: DebateSessionSummary[] = [];
  let indexDirty = false;

  // Sidecar files share the debate- prefix but are not debates.
  const names = (files.list(DEBATES_DIR) ?? []).filter(f =>
    f.endsWith('.json') && f.startsWith('debate-') && !isDebateSidecarFile(f) && !isDiagnosticsFile(f)
  );

  const readQueue: Array<{ filename: string; filePath: string }> = [];

  for (const f of names) {
    const filePath = path.join(DEBATES_DIR, f);
    try {
      const stat = statDebateFile(filePath);
      const cached = index.entries[f];
      if (cached && cached.mtimeMs === stat.mtimeMs) {
        summaries.push(cached.summary);
        nextIndex.entries[f] = cached;
      } else {
        readQueue.push({ filename: f, filePath });
        indexDirty = true;
      }
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message: `Stat failed for debate file: ${f}`, error: { name: (err as Error).name ?? 'Error', message: String(err) } });
    }
  }

  // Removed entries → dirty
  if (Object.keys(index.entries).length !== Object.keys(nextIndex.entries).length + readQueue.length) {
    indexDirty = true;
  }

  // Read changed/new files async (non-blocking). Each read is serialized against a
  // concurrent save for the SAME id via withIdLock (t/3415) — different ids read in
  // parallel as before.
  const reads = readQueue.map(({ filename, filePath }) => {
    const id = filename.replace(/^debate-/, '').replace(/\.json$/, '');
    return withIdLock(id, 'read', () => readDebateFile(filePath)).then(raw => {
      const data = JSON.parse(raw) as Record<string, unknown>;
      const summary = extractSummary(data);
      const stat = statDebateFile(filePath);
      nextIndex.entries[filename] = { mtimeMs: stat.mtimeMs, summary };
      summaries.push(summary);
    }).catch((err) => {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debateIO',
        level: 'warn',
        message: `Skipping corrupt debate file: ${filename}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
    });
  });
  await Promise.all(reads);

  if (indexDirty) saveIndex(nextIndex);

  summaries.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
  return summaries;
}

export async function loadDebateSession(id: string): Promise<unknown> {
  const filePath = debateFilePath(id); // validates id — throws before touching the lock map
  return withIdLock(id, 'read', async () => {
    if (!files.exists(filePath)) {
      throw new Error(`Debate session not found: ${id}`);
    }
    return JSON.parse(await readDebateFile(filePath));
  });
}

/** For a completed debate (has a concluding turn) that lacks a calibration_log, extract +
 *  append the calibration data point. Never blocks the save. Extracted from
 *  saveDebateSession (t/1914). */
function embedCalibrationIfCompleted(session: unknown, topic: CampSlice): void {
  try {
    const s = session as { transcript?: { type: string }[]; calibration_log?: unknown };
    if (s?.transcript?.some(e => e.type === 'concluding') && !s.calibration_log) {
      const dataRoot = path.dirname(DEBATES_DIR);
      const dataPoint = extractCalibrationData(session as Parameters<typeof extractCalibrationData>[0], 'local' as const, { camps: topic });
      const revision = topicRevisionFor(topic, session as { id?: string; topic_id?: string }); // may throw: before the field is set, so a later save retries
      s.calibration_log = dataPoint;
      appendCalibrationLog(dataPoint, dataRoot, revision);
    }
  } catch { /* telemetry — silent by design;  calibration logging never blocks save */ }
}

/** Update the metadata index so the next list call skips re-reading this file (best-effort; a failure is logged, never thrown). */
function refreshIndexEntryAfterSave(id: string, session: unknown): void {
  try {
    const index = loadIndex();
    updateIndexEntry(index, id, session as Record<string, unknown>);
    saveIndex(index);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message: 'Debate index update after save failed', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
  }
}

/**
 * The stored debate at write time (read under the write lock), or null when none is stored yet.
 * An UNREADABLE stored file (corrupt JSON, a read error) cannot give its server-owned fields. `copy-aside` (the generic save: the caller's copy is the
 * user's work and must not be lost) keeps the unreadable file as `<name>.unreadable-<time>` so nothing is destroyed, records a WARN and carries nothing;
 * `refuse` (main's own passes, which only ever ADD to a stored debate) throws, as the hosted store does, and writes nothing. SO #7492 item 11.
 */
function readStoredDebateSync(filePath: string, onUnreadable: 'copy-aside' | 'refuse'): unknown {
  if (!files.exists(filePath)) return null;
  try {
    return JSON.parse(files.read(filePath).toString('utf-8'));
  } catch (err) {
    if (isPackPathRefusal(err)) throw err;
    const name = path.basename(filePath);
    if (onUnreadable === 'refuse') {
      throw new ActionableError({
        goal: `Write the server-owned fields of ${name}`,
        problem: `The stored debate ${name} could not be read; main will not write over it.`,
        location: 'taxonomy-editor/src/main/debateIO.ts saveServerOwnedFields',
        nextSteps: ['Open the debate once so it is saved from the editor, or restore the file from a backup', 'The pass is not retried for this debate until the file reads again'],
        innerError: err,
      });
    }
    const aside = `${filePath}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      files.write(aside, files.read(filePath), fs.renameSync);
    } catch (copyErr) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message: `The unreadable stored debate ${name} could not be copied aside`, error: { name: (copyErr as Error).name ?? 'Error', message: String(copyErr) } });
    }
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message: `Stored debate ${name} could not be read at write time; its unreadable copy was kept as ${path.basename(aside)} and the save carries no server-owned fields`, error: { name: (err as Error).name ?? 'Error', message: String(err) } });
    return null;
  }
}

/**
 * The generic debate save, and the ONLY one a renderer-facing channel reaches. t/2243 (TL p/32#751): it ALWAYS carries the stored server-owned fields
 * (lead_image, lead_image_attempt, round_titles, round_titles_attempt) over from the copy stored at write time and drops whatever the caller sent for
 * them, so a save of an old in-memory copy can neither erase nor set them. There is no flag to turn that off. Main's own passes write those fields
 * through saveServerOwnedFields, which no IPC save channel can reach.
 */
/** @param topic The topic the save is registered with (t/2778, PA ruling t/2778#68): the harvest on save writes the built-in AI topic's files only. */
export async function saveDebateSession(session: unknown, caller: string, topic: CampSlice): Promise<void> {
  assertTopicServed(); // t/3407: before anything is read, written or reported as at risk
  const id = (session as { id?: unknown } | null)?.id;
  await saveLocked(id, caller, topic, (stored) => keepStoredServerOwnedFields(session, stored));
}

/**
 * Whether the stored value of server-owned `field` stops main's own write of it: any stored value does, EXCEPT the one retry t/2365 allows. A lead-image
 * pick that FAILED (`lead_image_attempt.outcome === 'fetch-failed'`) is due again after 24 h (lib leadImagePickInput), so its attempt, and only its
 * attempt, may be replaced by the retry's new attempt or image, and only while the debate has no `lead_image`. A stored `lead_image`, or an attempt that is
 * `no-match`, `stored` or `disabled`, always wins. Judged on the copy read under the write lock, so a retry that raced another pass loses.
 */
function serverOwnedFieldBlocksWrite(stored: Record<string, unknown>, field: string): boolean {
  const value = stored[field];
  if (value === undefined) return false;
  if (field !== 'lead_image_attempt') return true;
  const retryable = (value as { outcome?: unknown } | null)?.outcome === 'fetch-failed';
  return !retryable || stored.lead_image !== undefined;
}

/**
 * Main's own write of server-owned fields (the lead-image pick, the round-titles pass). Under the same per-id write lock it re-reads the stored debate and
 * writes ONLY `fields` (the four server-owned keys; any other key throws) into it, and only when the stored debate has none of THOSE fields yet (once per
 * pass: a record of the same pass that appeared while it ran wins; the other pass's fields do not block it), apart from the one retry of serverOwnedFieldBlocksWrite. Answers true when it wrote, false when it left the debate alone; an unknown debate rejects.
 * Not registered on any IPC channel: keep it that way (debateIO.test.ts pins it).
 */
/** @param topic The topic the save is registered with (t/2778): the harvest on save writes the built-in AI topic's files only. */
export async function saveServerOwnedFields(debateId: string, fields: Record<string, unknown>, caller: string, topic: CampSlice): Promise<boolean> {
  const bad = Object.keys(fields).filter(k => !(SERVER_OWNED_DEBATE_FIELDS as readonly string[]).includes(k));
  if (bad.length > 0) throw new Error(`saveServerOwnedFields: ${bad.join(', ')} is not a server-owned debate field`);
  return await saveLocked(debateId, caller, topic, (stored) => {
    if (stored === null || typeof stored !== 'object') throw new Error(`Debate session not found: ${debateId}`);
    const blocked = Object.keys(fields).some(f => serverOwnedFieldBlocksWrite(stored as Record<string, unknown>, f));
    return blocked ? null : { ...(stored as Record<string, unknown>), ...fields };
  }, 'refuse');
}

/** Writes the debate `compose(stored)` returns under the per-id write lock; `compose` returning null leaves the debate alone. Answers whether it wrote. */
async function saveLocked(rawId: unknown, caller: string, topic: CampSlice, compose: (stored: unknown) => unknown, onUnreadable: 'copy-aside' | 'refuse' = 'copy-aside'): Promise<boolean> {
  if (!rawId || typeof rawId !== 'string') {
    throw new Error('Cannot save debate session: missing or invalid ID');
  }
  const id: string = rawId;
  const data = { id };
  const filePath = debateFilePath(id); // validates id — throws before touching the lock map

  return withIdLock(id, 'write', async (): Promise<boolean> => {
    const session = compose(readStoredDebateSync(filePath, onUnreadable));
    if (session === null) return false;
    // Embed calibration data for completed debates before saving (best-effort).
    embedCalibrationIfCompleted(session, topic);

    // Crash-safe persistence (t/1140): safe-serialize (circular/non-serializable fields fall
    // back to a sanitizing replacer and are logged) + atomic temp+rename so a crash mid-write
    // can't leave a truncated session file.
    const { json, hadError, errorMessage } = safeSerialize(session, 2);
    if (hadError) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debateIO', level: 'warn',
        message: `Debate session ${data.id} saved via sanitizing fallback (non-serializable fields stripped): ${errorMessage}`,
        error: { name: 'SerializationFallback', message: errorMessage ?? 'unknown' },
      });
    }
    try {
      writeHeldFile(files, filePath, json + '\n');
    } catch (err) {
      // t/1638: writeHeldFile (t/1627) throws on a total-loss save naming only
      // filePath/tmpPath; re-throw enriched with the debate-specific state (id, run_id,
      // turn_count + preserved .tmp). record() + throw stay here (ADR-003 in-catch rule).
      const { runId, turnCount, tmpPath } = computeSaveLossContext(session, filePath);
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debateIO', level: 'error',
        message: `Debate save failed for ${data.id} (run ${runId}, ${turnCount} turns) — payload preserved at ${tmpPath}`,
        data: { debateId: data.id, runId, turnCount, tmpPath },
        error: { name: (err as Error).name ?? 'Error', message: String((err as Error).message ?? err), stack: (err as Error).stack },
      });
      // t/3415: when the inner failure is writeHeldFile's own ActionableError, it has
      // already computed the ACTUAL lock holder and correctly distinguished self-lock
      // ("the Electron process itself") from an external lock — reuse that diagnosis
      // instead of overwriting it with a hardcoded "Windows antivirus/indexer" guess,
      // which misdirects a same-process self-lock user straight to a useless AV exclusion.
      const inner = err instanceof ActionableError ? err : undefined;
      const problem = inner
        ? `${inner.problem} Debate ${data.id}, run ${runId}: ${turnCount} turns are at risk of being lost.`
        : `The atomic write to ${filePath} failed after exhausting the rename-retry budget and the in-place copy fallback. Debate ${data.id}, run ${runId}: ${turnCount} turns are at risk of being lost.`;
      throw new ActionableError({
        goal: `Save debate ${data.id} (run ${runId}, ${turnCount} turns) to ${filePath}`,
        problem,
        location: 'taxonomy-editor/src/main/debateIO.ts saveDebateSession',
        nextSteps: [
          `The full session snapshot for debate ${data.id} (run ${runId}, ${turnCount} turns) is preserved at ${tmpPath} and was NOT deleted — it is the only durable copy. Do not remove it.`,
          `Retry the save once the file lock clears; the next successful save re-persists all ${turnCount} turns and replaces ${filePath}, after which ${tmpPath} may be removed.`,
          inner?.nextSteps[2] ?? `If saves keep failing, exclude the debates directory from antivirus/search-indexer scanning.`,
        ],
        innerError: err,
      });
    }

    refreshIndexEntryAfterSave(data.id, session);

    getGlobalRecorder()?.record({
      type: 'state.save', component: 'debateIO', level: 'info',
      message: 'Debate saved',
      data: { debate_id: data.id, caller, save_mode: 'electron-main' },
    });

    // Harvest debate_tested tier increments after save (t/3330). Deferred so harvest never
    // blocks save latency. Flag default-OFF until coordinated corpus reconcile (t/3330#2).
    const _session = session;
    const _id = data.id;
    setImmediate(() => {
      if (process.env.HARVEST_DEBATE_TESTED_ON_SAVE !== '1') return;
      try {
        harvestDebateTestedForSession(_session as HarvestableSession, PROJECT_ROOT, topic);
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'debateIO', level: 'warn',
          message: `debate_tested auto-harvest failed for ${_id}`,
          error: { name: (err as Error).name ?? 'Error', message: String(err) },
        });
      }
    });
    return true;
  });
}

/** The folder the debates (and their stored lead images) live in: the one place that knows it, so callers do not rebuild it from the data root. */
export function getDebatesDir(): string {
  return DEBATES_DIR;
}

/** The three names a debate's stored lead image can have (lib/debate/leadImageCredit.ts leadImageBlobKey). */
const LEAD_IMAGE_EXTENSIONS = ['jpg', 'png', 'webp'] as const;

export function deleteDebateSession(id: string): void {
  const filePath = debateFilePath(id);
  if (!files.exists(filePath)) {
    throw new Error(`Debate session not found: ${id}`);
  }
  removeCliRunsSources(id); // before the debate, so a failure leaves the debate deletable again
  files.remove(filePath);
  // t/2296, t/2993: the stored lead image, comments and glossary go with their debate. The debate is already gone, so a failure
  // here warns and the delete still succeeds.
  const sidecars = [...LEAD_IMAGE_EXTENSIONS.map(ext => `debate-${id}.lead.${ext}`), `debate-${id}-comments.json`, `debate-${id}-glossary.json`];
  for (const name of sidecars) removeDebateSidecar(name);

  // Remove from metadata index
  try {
    const index = loadIndex();
    delete index.entries[`debate-${id}.json`];
    saveIndex(index);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message: `Debate index cleanup after delete failed for ${id}`, error: { name: (err as Error).name ?? 'Error', message: String(err) } });
  }
}

/** A missing file is fine. File names only in the warning, never contents. */
function removeDebateSidecar(name: string): void {
  try {
    files.remove(path.join(DEBATES_DIR, name));
  } catch (err) {
    const message = `Could not delete ${name} with its debate`;
    console.warn(`WARN debateIO: ${message}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateIO', level: 'warn', message, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

// ── Debate comments ────────────────────────────────────────

function commentsFilePath(debateId: string): string {
  assertSafeId(debateId, 'debate id');
  return path.join(DEBATES_DIR, `debate-${debateId}-comments.json`);
}

export function loadDebateComments(debateId: string): unknown {
  const filePath = commentsFilePath(debateId);
  if (!files.exists(filePath)) {
    return { _schema_version: '1', debateId, comments: [] };
  }
  const raw = files.read(filePath).toString('utf-8');
  return JSON.parse(raw);
}

export function saveDebateComments(debateId: string, data: unknown): void {
  writeHeldFile(files, commentsFilePath(debateId), JSON.stringify(data, null, 2));
}

// ── Debate glossary (admin layer, t/1530) ──────────────────

export function loadDebateGlossary(debateId: string): LoadedDebateGlossary {
  return loadGlossaryFile(DEBATES_DIR, debateId);
}

/** The debate must exist: source_turns are checked against its transcript. */
export async function saveDebateGlossary(debateId: string, glossary: unknown, baseVersion: string): Promise<SavedDebateGlossary> {
  const session = await loadDebateSession(debateId) as { transcript?: unknown[] };
  const transcriptLength = Array.isArray(session.transcript) ? session.transcript.length : 0;
  return saveGlossaryFile(DEBATES_DIR, debateId, glossary, baseVersion, transcriptLength);
}
