// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Inquiry — Electron main-process job runner (t/3579). Runs the SHARED lib/debate
// `runInquiryPipeline` (t/3585) in-process, mirroring `briefExportHandlers.ts`'s local
// job-Map pattern (t/2840) minus the server-only concerns: desktop is single-user, so
// there is no auth gate, no per-user quota, no rate limiting, and no cross-replica
// persistence fallback (`server/inquiryJobs.ts`/`storage/inquiryResultStore.ts`, t/3578) —
// a single in-memory Map is the complete, durable-enough store for one desktop process.
//
// `status`/`terminationReason`/`resultId`/`error` field names and the terminal
// done/done_truncated/failed vocabulary mirror the server's InquiryStatusResponse
// (t/3578, ServerAPI's inquiryJobs.ts) exactly — Rosetta Stone's bridge (t/3582) polls
// both builds through the same shape. `InquiryJobStatus`, `isTerminalStatus`, and
// `deriveTruncation` are the canonical hoisted symbols from lib/inquiry (t/3609) — no
// local duplicates.
//
// t/3683: persistence + history/export leg. Completed results are also written to
// userData/inquiry-results (mirrors briefExportHandlers.ts's filesystem + _index.json
// pattern, t/2840) — the in-memory `jobs` Map alone isn't durable enough for "My
// Questions" history to survive the 30-min TTL sweep or an app restart. `get-inquiry`
// falls back to the persisted result when the in-memory job is gone (mirrors the
// server's cross-replica fallback, routes/inquiry.ts) because useInquiryStore.ts opens
// history rows via getInquiry, not a separate "view" call.

import { app, dialog, BrowserWindow } from 'electron';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import type { TopicContext } from '../../../../lib/topic/index.js';
import { PROJECT_ROOT, readTaxonomyFileFor } from '../fileIO.js';
import { computeEmbeddings } from '../embeddings.js';
import { makeElectronAIAdapter } from '../electronAIAdapter.js';
import { assembleNodeEmbeddings, type NodeEmbeddingMap } from '../../../../lib/debate/relevanceSelection.js';
import type { GroundingTaxonomy } from '../../../../lib/debate/inquiryGrounding.js';
import { runInquiryPipeline, type InquiryPipelineDeps, type InquiryStage } from '../../../../lib/debate/inquiryPipeline.js';
import { runHeadlessDebate } from '../../../../lib/debate/headlessRunner.js';
import { resolvePoverInfo } from '../../../../lib/debate/soulDocLoader.js';
import { loadTaxonomyIn, loadTaxonomyFor, type TopicTaxonomy } from '../../../../lib/debate/taxonomyLoader.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import type { DebateSession } from '../../../../lib/debate/types/session.js';
import { stageProgress, type DebateProgressUpdate } from '../../../../lib/debate/debateProgressMapping.js';
import { assertTopicServed } from '../servedTopic.js';
import { topicUserDir } from '../topicUserDir.js';
import { loadModelRegistry } from '../../../../lib/ai-client/registry.js';
import { saveDebateSession, deleteDebateSession } from '../debateIO.js';
import {
  createInquirySchemas, type InquiryRequest, type InquiryResult,
  type InquiryJobStatus, isTerminalStatus, deriveTruncation,
} from '../../../../lib/inquiry/index.js';
import type { InquiryPipelineStage, InquiryStageTimings } from '../../../../lib/inquiry/jobStatus.js';
import { advanceStageTimings } from '../../../../lib/inquiry/jobStatus.js';
import { inquiryToJson, inquiryToMarkdown, inquiryToPrintHtml, inquiryExportFilename } from '../../../../lib/inquiry/inquiryExport.js';
import { ActionableError, errorMessage } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { registerJob } from '../runningWork.js';
import { trustedHandle } from './trustedHandle.js';

const JOB_TTL_MS = 30 * 60_000; // matches server's INQUIRY_JOB_TTL_MS (t/3578#6) — deep fidelity can run ~45 min

interface InquiryJob {
  jobId: string;
  status: InquiryJobStatus;
  progressPct: number;
  /** t/4710/t/4711/t/4713: fine-grained detail line during the Debate stage (e.g. "Round 2 of
   *  4 · Skeptic responding"). Only ever non-null while status === 'debating' — setStatus
   *  clears it on every other transition. */
  stageDetail: string | null;
  terminationReason: string | null;
  resultId: string | null;
  error: string | null;
  result: InquiryResult | null;
  startedAt: number;
  /** t/327: per-stage timings (start/end time per stage). Includes transitions from queued
   *  through terminal. */
  stageTimings: InquiryStageTimings;
}

const jobs = new Map<string, InquiryJob>();

// ── Local persistence (t/3683) — mirrors briefExportHandlers.ts's filesystem + _index.json
// pattern (t/2840): userData/inquiry-results/inquiry-<jobId>.json + a listing index. Desktop
// has no auth/multi-user concept, so this is a flat single-user store (no per-user subdir,
// unlike server/storage/inquiryResultStore.ts). ──

/** Cheap listing row for "My Questions" history. Field-for-field identical to the server's
 *  InquiryResultSummary (storage/inquiryResultStore.ts) and the renderer bridge's copy
 *  (bridge/types.ts) — a third hand-kept copy of the same shape. Flagged, not blocked on:
 *  worth a t/3609-style hoist to lib/inquiry next time all three are touched. */
interface InquiryResultSummary {
  jobId: string;
  question: string;
  debateId: string | null;
  truncated: boolean;
  terminationReason?: string;
  createdAt: string;
  /** t/4895: display title set by renameInquiryResult — question itself never changes. */
  title?: string;
}

const INQUIRY_INDEX_FILE = '_index.json';
function inquiryResultsDir(): string { return topicUserDir(app.getPath('userData'), 'inquiry-results'); }

// jobId reaches `inquiryResultFile` from the renderer-supplied `get-inquiry` IPC param (untrusted —
// TS types are erased at runtime, per the Electron IPC boundary rule) as well as from our own
// randomUUID() jobs. Mirrors server storage/fileIO.ts's assertSafeId: reject anything outside
// alphanumeric/hyphen/underscore BEFORE it reaches a file path, closing the `../../etc/passwd`-style
// traversal a raw template-string join would otherwise allow.
const SAFE_JOB_ID_RE = /^[a-zA-Z0-9_-]+$/;
function isSafeJobId(jobId: string): boolean { return SAFE_JOB_ID_RE.test(jobId); }
function inquiryResultFile(jobId: string): string { return path.join(inquiryResultsDir(), `inquiry-${jobId}.json`); }

function readInquiryIndex(): InquiryResultSummary[] {
  try { return JSON.parse(fs.readFileSync(path.join(inquiryResultsDir(), INQUIRY_INDEX_FILE), 'utf-8')) as InquiryResultSummary[]; }
  // eslint-disable-next-line local/require-warn-on-degraded-catch-return -- ENOENT on first run is normal new-user state; [] is the correct baseline, not a degraded fallback
  catch { /* no index yet / unreadable → empty list — silent by design (ADR-003) */ return []; }
}
function writeInquiryIndex(entries: InquiryResultSummary[]): void {
  fs.mkdirSync(inquiryResultsDir(), { recursive: true });
  fs.writeFileSync(path.join(inquiryResultsDir(), INQUIRY_INDEX_FILE), JSON.stringify(entries, null, 2), 'utf-8');
}
function upsertInquiryIndex(row: InquiryResultSummary): void {
  const entries = readInquiryIndex();
  const i = entries.findIndex(e => e.jobId === row.jobId);
  if (i >= 0) entries[i] = row; else entries.push(row);
  writeInquiryIndex(entries);
}

/** Persist a completed result BEFORE the caller flips the job to a terminal status — a poll
 *  observing `done`/`done_truncated` is then guaranteed the result is loadable (mirrors the
 *  server's ordering, inquiryJobs.ts). */
function persistInquiryResult(jobId: string, result: InquiryResult, summary: InquiryResultSummary): void {
  fs.mkdirSync(inquiryResultsDir(), { recursive: true });
  fs.writeFileSync(inquiryResultFile(jobId), JSON.stringify(result, null, 2), 'utf-8');
  upsertInquiryIndex(summary);
}

function loadPersistedInquiryResult(jobId: string): InquiryResult | null {
  try { return JSON.parse(fs.readFileSync(inquiryResultFile(jobId), 'utf-8')) as InquiryResult; }
  // eslint-disable-next-line local/require-warn-on-degraded-catch-return -- ENOENT means the result is absent (never run, swept before this feature landed, or unknown id); null is the correct "not found" outcome
  catch { /* result absent → null (get-inquiry surfaces "not found") — silent by design (ADR-003) */ return null; }
}

/** Best-effort dangle-tolerant debate reference off the (passthrough) result — mirrors
 *  server's readDebateRef (inquiryJobs.ts). The contract does not declare `debateId`. */
function readDebateRef(result: InquiryResult): string | null {
  const v = (result as unknown as Record<string, unknown>).debateId;
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** Validates and trims a rename/title input — mirrors the server's own hand-rolled checks in
 *  storage/inquiryResultStore.ts (t/4892) exactly, not InquiryTitleSchema (which that file
 *  doesn't use either). Throws ActionableError on empty or over-200-char input. */
function normalizeInquiryTitle(title: string): string {
  const normalized = title.trim();
  if (!normalized) {
    throw new ActionableError({
      goal: 'Rename an inquiry result',
      problem: 'Title cannot be empty',
      location: 'ipc/inquiryHandlers.ts → renameInquiryResult',
      nextSteps: ['Provide a non-empty title'],
    });
  }
  if (normalized.length > 200) {
    throw new ActionableError({
      goal: 'Rename an inquiry result',
      problem: 'Title is too long (max 200 characters)',
      location: 'ipc/inquiryHandlers.ts → renameInquiryResult',
      nextSteps: ['Use a shorter title'],
    });
  }
  return normalized;
}

/** t/4895/t/4892: rename a desktop inquiry result — sets the display `title` on both the
 *  result file and its index row, leaving `question` (what was actually asked) untouched.
 *  Reads and validates both the file and the index row before writing either (mirrors the
 *  server's ordering fix, t/4892#4 condition 3 — never write the file then 404 on the index). */
function renameInquiryResult(jobId: string, title: string): void {
  if (!isSafeJobId(jobId)) {
    throw new ActionableError({
      goal: 'Rename an inquiry result',
      problem: `Invalid inquiry job id: ${jobId}`,
      location: 'ipc/inquiryHandlers.ts → renameInquiryResult',
      nextSteps: ['Verify the inquiry result id'],
    });
  }
  const normalized = normalizeInquiryTitle(title);
  const result = loadPersistedInquiryResult(jobId);
  if (!result) {
    throw new ActionableError({
      goal: 'Rename an inquiry result',
      problem: `Inquiry result not found: ${jobId}`,
      location: 'ipc/inquiryHandlers.ts → renameInquiryResult',
      nextSteps: ['Verify the inquiry result exists'],
    });
  }
  const entries = readInquiryIndex();
  const i = entries.findIndex(e => e.jobId === jobId);
  if (i < 0) {
    throw new ActionableError({
      goal: 'Rename an inquiry result',
      problem: `Inquiry result index row not found: ${jobId}`,
      location: 'ipc/inquiryHandlers.ts → renameInquiryResult',
      nextSteps: ['Verify the inquiry result index is consistent'],
    });
  }

  (result as unknown as { title?: string }).title = normalized;
  fs.writeFileSync(inquiryResultFile(jobId), JSON.stringify(result, null, 2), 'utf-8');
  entries[i].title = normalized;
  writeInquiryIndex(entries);

  // t/4895: get-inquiry serves job.result straight from the in-memory jobs Map while the job
  // is still within its TTL — that's a SEPARATE object from the one just read off disk above,
  // so without this the rename wouldn't be visible until the job is swept or the app restarts.
  const liveJob = jobs.get(jobId);
  if (liveJob?.result) (liveJob.result as unknown as { title?: string }).title = normalized;
}

/** t/4895/t/4892: delete a desktop inquiry result and its linked artefacts. Desktop has no
 *  shares (unlike the server's step 1) and no separate durable job-record store (the in-memory
 *  `jobs` Map is the closest equivalent, best-effort cleared). If `debateId` is set, the linked
 *  debate session is deleted too, best-effort — mirrors the server's idempotent-best-effort
 *  ordering (t/4892): never let a cleanup-step failure block the delete itself. */
function deleteInquiryResult(jobId: string): void {
  if (!isSafeJobId(jobId)) {
    throw new ActionableError({
      goal: 'Delete an inquiry result',
      problem: `Invalid inquiry job id: ${jobId}`,
      location: 'ipc/inquiryHandlers.ts → deleteInquiryResult',
      nextSteps: ['Verify the inquiry result id'],
    });
  }
  const result = loadPersistedInquiryResult(jobId);
  if (!result) {
    throw new ActionableError({
      goal: 'Delete an inquiry result',
      problem: `Inquiry result not found: ${jobId}`,
      location: 'ipc/inquiryHandlers.ts → deleteInquiryResult',
      nextSteps: ['Verify the inquiry result exists'],
    });
  }

  const debateId = readDebateRef(result);
  if (debateId) {
    try {
      deleteDebateSession(debateId);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'inquiry-desktop', level: 'warn',
        message: `Linked debate session delete failed during inquiry delete (best-effort) — jobId=${jobId}, debateId=${debateId}`,
        error: { name: (err as Error).name ?? 'Error', message: errorMessage(err) },
      });
    }
  }

  jobs.delete(jobId); // best-effort — the in-memory job entry is otherwise swept by its own TTL

  fs.unlinkSync(inquiryResultFile(jobId));
  const entries = readInquiryIndex();
  const i = entries.findIndex(e => e.jobId === jobId);
  if (i >= 0) {
    entries.splice(i, 1);
    writeInquiryIndex(entries);
  }
}

// t/4710/t/4711/t/4713: local PROGRESS table replaced by the shared stageProgress() mapping
// (lib/debate/debateProgressMapping.ts) — same mapping the server leg reads, so the bar no
// longer sits at a fixed percentage for the whole (longest) Debate stage.

/** t/327: Apply the stageTimings rule on a status change: end the previous stage, start the
 *  next. On terminal status, end the current stage and don't start a new one (no next stage). */
/** Map InquiryJobStatus (the full status including queued/terminal) to InquiryPipelineStage
 *  (the 4 pipeline stages). Used by setStatus to track stage timings. Queued and terminal
 *  statuses have no mapping (they're not pipeline stages). */
function jobStatusToPipelineStage(status: InquiryJobStatus): InquiryPipelineStage | undefined {
  switch (status) {
    case 'grounding': return 'grounding';
    case 'debating': return 'debating';
    case 'judging': return 'judging';
    case 'synthesizing': return 'synthesizing';
    case 'queued': // not a pipeline stage
    case 'done':
    case 'done_truncated':
    case 'failed':
      return undefined;
    default: {
      const _x: never = status;
      return _x;
    }
  }
}

function setStatus(job: InquiryJob, status: InquiryJobStatus): void {
  const prevStatus = job.status;
  const prevStage = jobStatusToPipelineStage(prevStatus);
  const nextStage = jobStatusToPipelineStage(status);

  job.status = status;
  job.progressPct = stageProgress(status);
  // stageDetail only applies while debating (set by onDebateProgress below, as fine-grained
  // events arrive); clear it on every other transition so a stale round/speaker line doesn't
  // linger once the stage has moved on.
  if (status !== 'debating') job.stageDetail = null;

  // t/327: record stage transition timings. A same-status repeat (e.g. deriving→grounding, both
  // mapping to 'grounding') is not a transition, so it must not restart the stage's clock.
  if (prevStatus !== status) {
    const now = Date.now();
    if (nextStage !== undefined) {
      advanceStageTimings(job.stageTimings, prevStage, nextStage, now);
    } else if (isTerminalStatus(status) && prevStage !== undefined) {
      // Terminal: end the stage the job was in (the last stage, or the one a failed job died in).
      job.stageTimings[prevStage].endedAt = now;
    }
  }
}

function sweepJobs(): void {
  const now = Date.now();
  for (const [id, j] of jobs) {
    if (isTerminalStatus(j.status) && now - j.startedAt > JOB_TTL_MS) jobs.delete(id);
  }
}

// Map the pipeline's stage vocabulary (deriving/grounding/debating/projecting/synthesizing) onto the
// job's coarser status set — mirrors server inquiryPipelineDeps.ts's mapStage exactly.
function mapStage(stage: InquiryStage): InquiryJobStatus {
  switch (stage) {
    case 'deriving':
    case 'grounding': return 'grounding';
    case 'debating': return 'debating';
    case 'projecting': return 'judging';
    case 'synthesizing': return 'synthesizing';
    default: { const _x: never = stage; return _x; }
  }
}

// ── Grounding taxonomy (Electron-local corpus read) ──
//
// readTaxonomyFile only serves accelerationist/safetyist/skeptic (main process convention —
// see the camp check in ipc/taxonomyHandlers.ts); unlike the server's getAssembledCorpus, there
// is no separate 'cross-cutting' pov file to read here. The cc camp's GroundingEnvelope entry
// stays empty from this build (nodesByCamp is a PARTIAL record by design, ADR-001) — the
// situationNodes (read via readTaxonomyFile('situations'), which itself falls back to
// cross-cutting.json) still populate the anchor-situation selection.
async function buildGroundingTaxonomy(ctx: TopicContext): Promise<GroundingTaxonomy> {
  const povNodes: GroundingTaxonomy['povNodes'] = [];
  const nodeEmbeddings: NodeEmbeddingMap = {};
  const sitFile = readTaxonomyFileFor(ctx, 'situations') as { nodes?: GroundingTaxonomy['situationNodes'] } | null;
  const situationNodes = sitFile?.nodes ?? [];
  const embed = (texts: string[], ids?: string[]): Promise<number[][]> => computeEmbeddings(texts, ids);

  for (const pov of ctx.campKeys) {
    try {
      const file = readTaxonomyFileFor(ctx, pov) as { nodes?: GroundingTaxonomy['povNodes'] } | null;
      // t/4432: exclude superseded nodes — grounding is new selection, not historical lookup
      // (SO C1, t/4355; same rule lib/debate/taxonomyLoader.ts's loadTaxonomy applies). Kept
      // local rather than a shared lib export (p/815#5) — a cross-role contract is T1, and a
      // 1-line filter duplicated in 2 files doesn't need its own abstraction.
      const nodes = (file?.nodes ?? []).filter(n => !n.superseded_by);
      povNodes.push(...nodes);
      const { nodeEmbeddings: povEmbeddings } = await assembleNodeEmbeddings(pov, nodes, [], embed, null);
      Object.assign(nodeEmbeddings, povEmbeddings);
    } catch (err) {
      // A missing/unreadable pov file degrades to skipping that camp's nodes (envelope is
      // partial over camps by design) — WARN so the degradation is visible (root AGENTS.md).
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'inquiry-desktop', level: 'warn',
        message: `Grounding taxonomy: pov '${pov}' unreadable — skipped`,
        error: { name: (err as Error).name ?? 'Error', message: errorMessage(err) },
      });
    }
  }
  return { povNodes, situationNodes, nodeEmbeddings };
}

// Main-branch taxonomy is immutable at runtime within a single desktop session — memoize
// rather than re-reading per inquiry (mirrors server's getLoadedTaxonomy, t/3581).
let _loadedTaxonomy: { topic: TopicContext; taxonomy: TopicTaxonomy } | null = null;
function getLoadedTaxonomy(ctx: TopicContext): TopicTaxonomy {
  if (_loadedTaxonomy?.topic !== ctx) _loadedTaxonomy = { topic: ctx, taxonomy: ctx.id === BUILTIN_AI_MANIFEST.topic.id ? loadTaxonomyIn(ctx, PROJECT_ROOT) : loadTaxonomyFor(ctx) };
  return _loadedTaxonomy.taxonomy;
}

// ── Job creation + async runner ──

function startJob(ctx: TopicContext, request: InquiryRequest): InquiryJob {
  sweepJobs();
  const now = Date.now();
  const job: InquiryJob = {
    jobId: randomUUID(),
    status: 'queued',
    progressPct: 0,
    stageDetail: null,
    terminationReason: null,
    resultId: null,
    error: null,
    result: null,
    startedAt: now,
    // t/327: initialize stageTimings with all 4 pipeline stages (undefined start/end until they're entered)
    stageTimings: {
      grounding: {},
      debating: {},
      judging: {},
      synthesizing: {},
    },
  };
  jobs.set(job.jobId, job);
  void runJob(ctx, job, request);
  return job;
}

async function runJob(ctx: TopicContext, job: InquiryJob, request: InquiryRequest): Promise<void> {
  // t/4682: captured by the runDebate lambda below so it survives past runInquiryPipeline,
  // which only returns the derived InquiryResult — the full session is otherwise discarded,
  // leaving nothing for "View raw run" (debateIO) to load on desktop.
  let debateSession: DebateSession | undefined;
  try {
    const adapter = makeElectronAIAdapter('Inquiry');
    const deps: InquiryPipelineDeps = {
      registry: loadModelRegistry(PROJECT_ROOT),
      taxonomy: await buildGroundingTaxonomy(ctx),
      camps: ctx,
      embed: (texts: string[]) => computeEmbeddings(texts),
      // t/4025/t/4050: deriveDebateConfig runs inside runInquiryPipeline without a soulResolver
      // (InquiryPipelineDeps has no passthrough for it), so the config this lambda receives
      // lacks one. Add it here so Electron-run debates record soul_provenance like cli.ts does.
      // t/4713: onProgress is forwarded straight through to runHeadlessDebate's own param — the
      // debate-progress → fraction mapping lives entirely in debateProgressMapping.ts (onDebateProgress below).
      // t/284 item 6: the question must reach the debate unchanged. deriveDebateConfig sets
      // config.topic = request.question, so a mismatch means the topic was altered upstream.
      // Fail before the debate spends anything, rather than silently running a different topic.
      runDebate: (config, question, onProgress) => {
        if (config.topic !== question) {
          throw new ActionableError({
            goal: 'Run an inquiry debate',
            problem: `Debate topic does not match the inquiry question (topic="${config.topic}")`,
            location: 'ipc/inquiryHandlers.ts → runJob → runDebate',
            nextSteps: ['Check deriveDebateConfig: config.topic must equal request.question'],
          });
        }
        return runHeadlessDebate({ ...config, soulResolver: resolvePoverInfo }, adapter, getLoadedTaxonomy(ctx), ctx, onProgress)
          .then(r => {
            debateSession = r.session;
            return { session: r.session, terminationReason: r.terminationReason };
          });
      },
      adapter,
      onStage: (stage: InquiryStage) => setStatus(job, mapStage(stage)),
      // t/4710/t/4713: fine-grained Debate-stage progress — stageProgress('debating', fraction)
      // replaces the fixed 40% the old PROGRESS table held for this (longest) stage.
      // A late event after the stage has moved on is ignored, so the bar never moves backwards
      // and a stale round/speaker line never reappears (t/4710 AC1: monotonic).
      onDebateProgress: (update: DebateProgressUpdate) => {
        if (job.status !== 'debating') return;
        job.progressPct = Math.max(job.progressPct, stageProgress('debating', update.fraction));
        job.stageDetail = update.detail;
      },
    };
    const result = await runInquiryPipeline(request, deps);

    const { truncated, terminationReason } = deriveTruncation(result);
    job.result = result;
    job.resultId = job.jobId;
    job.terminationReason = terminationReason ?? null;

    // Persist BEFORE flipping to a terminal state (t/3683) — a poll observing done/done_truncated
    // is then guaranteed the result is loadable, and "My Questions" history survives the TTL
    // sweep / an app restart even though the in-memory job does not.
    try {
      persistInquiryResult(job.jobId, result, {
        jobId: job.jobId,
        question: request.question,
        debateId: readDebateRef(result),
        truncated,
        terminationReason,
        createdAt: new Date().toISOString(),
      });
    } catch (persistErr) {
      // A failed persist must not fail the inquiry itself — the user still sees their answer this
      // session, they just lose history durability for it. WARN so the degradation is visible.
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'inquiry-desktop', level: 'warn',
        message: `Failed to persist inquiry result ${job.jobId} — answer is shown but will not survive an app restart`,
        error: { name: (persistErr as Error).name ?? 'Error', message: errorMessage(persistErr) },
      });
    }

    // t/4682/t/4678: save the full session through debateIO (desktop has no quota, so unlike
    // web's excludeFromQuota flag there's nothing to suppress) — this is what makes the inquiry
    // debate show up in My Debates and fixes "View raw run" on desktop.
    if (debateSession) {
      debateSession.origin = { mode: 'inquiry', inquiry_id: job.jobId };
      try {
        await saveDebateSession(debateSession, 'inquiry-desktop', ctx); // t/2778: the topic these handlers were registered with
      } catch (saveErr) {
        // A failed save must not fail the inquiry itself — the answer is still shown this
        // session, "View raw run" and My Debates just won't have it. WARN per ADR-003.
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'inquiry-desktop', level: 'warn',
          message: `Failed to save inquiry debate session ${debateSession.id} — it will not appear in My Debates or support "View raw run"`,
          error: { name: (saveErr as Error).name ?? 'Error', message: errorMessage(saveErr) },
        });
      }
    }

    setStatus(job, truncated ? 'done_truncated' : 'done');
  } catch (err) {
    job.error = errorMessage(err);
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'inquiry-desktop', level: 'error',
      message: `Desktop inquiry job failed at ${job.status}`,
      error: { name: (err as Error).name ?? 'Error', message: job.error, stack: (err as Error).stack },
    });
    setStatus(job, 'failed');
  } finally {
    job.startedAt = Date.now(); // restart the TTL clock from the terminal state
  }
}

/** The poll view — matches Rosetta Stone's InquiryStatusResponse field names verbatim (t/3582#2). */
function jobView(job: InquiryJob): Record<string, unknown> {
  const base = {
    jobId: job.jobId,
    status: job.status,
    progressPct: job.progressPct,
    // t/4713: omitted (not null) when absent — matches the bridge contract's optional field.
    ...(job.stageDetail ? { stageDetail: job.stageDetail } : {}),
    terminationReason: job.terminationReason,
    resultId: job.resultId,
    error: job.error,
    // t/327: stageTimings is always sent (all four stages, empty until entered)
    stageTimings: job.stageTimings,
  };
  return job.result ? { ...base, result: job.result } : base;
}

/** Cross-restart / post-TTL fallback view (t/3683) — mirrors the server's cross-replica fallback
 *  (routes/inquiry.ts). `useInquiryStore.ts` opens a "My Questions" history row by calling
 *  get-inquiry, so once the in-memory job is gone the persisted result must still resolve. */
function diskFallbackView(jobId: string): Record<string, unknown> | null {
  if (!isSafeJobId(jobId)) return null; // reject before it ever reaches a file path (t/3683)
  const result = loadPersistedInquiryResult(jobId);
  if (!result) return null;
  const { truncated, terminationReason } = deriveTruncation(result);
  return {
    jobId,
    status: truncated ? 'done_truncated' : 'done',
    progressPct: 100,
    terminationReason: terminationReason ?? null,
    resultId: jobId,
    error: null,
    result,
  };
}

// ── Export ──

/** Render `html` to a PDF buffer via an offscreen BrowserWindow — mirrors debateExport.ts's
 *  debateToPdf pattern exactly. */
async function renderHtmlToPdf(html: string): Promise<Buffer> {
  const pdfWindow = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { offscreen: true } });
  try {
    await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const pdfBuffer = await pdfWindow.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
    return Buffer.from(pdfBuffer);
  } finally {
    pdfWindow.destroy();
  }
}

// ── IPC registration ──

export function registerInquiryHandlers(ctx: TopicContext): void {
  // t/3117: questions and exports take the registered topic's camps. The AI topic passes none to the export: it keeps its built-in labels.
  const { Request } = createInquirySchemas(ctx);
  const exportOpts = ctx.id === BUILTIN_AI_MANIFEST.topic.id ? undefined : { camps: ctx.camps };
  registerJob('A question is still being answered.', () => [...jobs.values()].some((job) => !isTerminalStatus(job.status)));
  trustedHandle('start-inquiry', (_event, request: unknown): { jobId: string } => {
    // t/3121: the grounding and debate code behind this handler knows only the AI camps. Refuse before any AI call (lifted after t/3110, t/3136).
    assertTopicServed();
    if (ctx.id !== BUILTIN_AI_MANIFEST.topic.id) {
      throw new ActionableError({
        goal: 'Answer a question', problem: `Ask a Question is not yet available for the topic '${ctx.id}' [INQUIRY_TOPIC_NOT_SERVED]`,
        location: 'ipc/inquiryHandlers.ts → start-inquiry', nextSteps: ['Open the AI policy data folder to ask a question'], code: 'INQUIRY_TOPIC_NOT_SERVED',
      });
    }
    const parsed = Request.safeParse(request);
    if (!parsed.success) {
      throw new Error('Invalid inquiry request: ' + parsed.error.message);
    }
    const job = startJob(ctx, parsed.data as InquiryRequest);
    return { jobId: job.jobId };
  });

  trustedHandle('get-inquiry', (_event, jobId: string): Record<string, unknown> | null => {
    const job = jobs.get(jobId);
    if (job) return jobView(job);
    return diskFallbackView(jobId); // job swept from memory / app restarted — try the disk (t/3683)
  });

  trustedHandle('list-inquiries', (): InquiryResultSummary[] => readInquiryIndex());

  // t/4895: desktop parity for t/4885's rename/delete — thrown ActionableErrors propagate to
  // the renderer unwrapped, matching 'start-inquiry's existing validation-throw convention.
  trustedHandle('rename-inquiry', (_event, jobId: string, title: string): void => {
    renameInquiryResult(jobId, title);
  });

  trustedHandle('delete-inquiry', (_event, jobId: string): void => {
    deleteInquiryResult(jobId);
  });

  trustedHandle('export-inquiry-to-file', async (
    event, result: InquiryResult, title: string, format: 'json' | 'markdown' | 'pdf',
  ): Promise<{ cancelled: boolean; filePath?: string }> => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { cancelled: true };

    const extMap: Record<typeof format, string> = { json: 'json', markdown: 'md', pdf: 'pdf' };
    const ext = extMap[format];
    const filterMap: Record<typeof format, { name: string; extensions: string[] }> = {
      json: { name: 'JSON', extensions: ['json'] },
      markdown: { name: 'Markdown', extensions: ['md'] },
      pdf: { name: 'PDF', extensions: ['pdf'] },
    };

    const dialogResult = await dialog.showSaveDialog(win, {
      title: 'Export Inquiry',
      defaultPath: inquiryExportFilename(title, ext),
      filters: [filterMap[format]],
    });
    if (dialogResult.canceled || !dialogResult.filePath) return { cancelled: true };
    const filePath = dialogResult.filePath;

    switch (format) {
      case 'json':
        fs.writeFileSync(filePath, inquiryToJson(result, exportOpts), 'utf-8');
        break;
      case 'markdown':
        fs.writeFileSync(filePath, inquiryToMarkdown(result, exportOpts), 'utf-8');
        break;
      case 'pdf':
        fs.writeFileSync(filePath, await renderHtmlToPdf(inquiryToPrintHtml(result, exportOpts)));
        break;
      default: { const _x: never = format; return _x; }
    }
    return { cancelled: false, filePath };
  });
}
