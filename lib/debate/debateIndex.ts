// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'fs';
import path from 'path';
import { isDebateSidecarFile } from './debateSidecarFiles.js';
import { isSafeId } from '../electron-shared/safeId.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { normalizeDebateOrigin } from './types/session.js';
import { campsFromTranscriptIn } from './debateCamps.js';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';
import type { DebateCamp } from './debateCamps.js';
import { draftListSummary, type DraftListSummary } from './draftTest/listSummary.js';

export interface DebateSessionSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  phase: string;
  topic_text?: string;
  model?: string;
  turn_count?: number;
  /** Camps that spoke, in the fixed order acc, saf, skp (t/1310). Absent = unknown (an entry from before index version 2); [] = no camp spoke. */
  camps?: DebateCamp[];
  app_version?: string;
  crux_addressed_ratio?: number | null;
  process_reward_mean?: number | null;
  claims_forgotten_rate?: number | null;
  taxonomy_mapped_ratio?: number | null;
  repetition_rate?: number | null;
  /** Set only for Ask a Question debates (t/4678) — drives the "Question" badge in My Debates. */
  origin_mode?: 'inquiry';
  /** inquiry-only: the inquiry job/result id, for the back-link to the question. */
  inquiry_id?: string;
  /** Set only for a draft test (t/4021): counts for its list row, never draft text. */
  draft?: DraftListSummary;
}

interface IndexEntry extends DebateSessionSummary {
  file_mtime: number;
  /** t/3010: set when the debate is listed in place: its file's name directly in the debates folder, where it is not `debate-{id}.json`. */
  source_file?: string;
}

/** Bumped 1 -> 2 for `camps` (t/1310): an older index is rejected by readIndex and rebuilt from the debate files. */
// t/3314: 2 -> 3 so rows cached without a topic's own camps are read again.
// t/4021: 3 -> 4 so draft tests get their counts.
const INDEX_VERSION = 4;

interface DebateIndex {
  version: typeof INDEX_VERSION;
  entries: Record<string, IndexEntry>;
  /** t/3034: CLI files already stored under `debate-{id}.json`, by path inside the debates folder, so an unchanged one is not read again. */
  copied?: Record<string, { mtime: number; id: string }>;
}

const INDEX_FILE = 'debates-index.json';

/** t/4679: only Ask a Question debates get origin_mode/inquiry_id — every other summary's shape
 *  stays byte-identical to today. Extracted out of extractSummary to keep its complexity flat. */
function extractInquiryFields(data: Record<string, unknown>): Pick<DebateSessionSummary, 'origin_mode' | 'inquiry_id'> {
  const normalizedOrigin = normalizeDebateOrigin(data.origin, data.inquiryJobId);
  if (normalizedOrigin?.mode !== 'inquiry') return {};
  return normalizedOrigin.inquiry_id
    ? { origin_mode: 'inquiry', inquiry_id: normalizedOrigin.inquiry_id }
    : { origin_mode: 'inquiry' };
}

export function extractSummary(data: Record<string, unknown>): DebateSessionSummary {
  const transcript = Array.isArray(data.transcript) ? data.transcript : [];
  const topic = data.topic as { final?: string; original?: string } | undefined;
  const turnEntries = transcript.filter((t: { type?: string }) => t.type === 'statement' || t.type === 'opening');

  const neutralEvals = data.neutral_evaluations as { checkpoint?: string; cruxes?: { status: string }[] }[] | undefined;
  const finalEval = (neutralEvals ?? []).find(e => e.checkpoint === 'final');
  let cruxAddressedRatio: number | null = null;
  if (finalEval?.cruxes && finalEval.cruxes.length > 0) {
    cruxAddressedRatio = finalEval.cruxes.filter(c => c.status === 'addressed').length / finalEval.cruxes.length;
  }

  const processRewards = data.process_rewards as { score: number }[] | undefined;
  let processRewardMean: number | null = null;
  if (processRewards && processRewards.length > 0) {
    processRewardMean = processRewards.reduce((s, pr) => s + pr.score, 0) / processRewards.length;
  }

  const an = data.argument_network as { nodes: { source_entry_id?: string }[] } | undefined;
  const ledger = data.unanswered_claims_ledger as { addressed_round?: number }[] | undefined;
  const totalClaims = an?.nodes.length ?? 0;
  const forgottenClaims = (ledger ?? []).filter(c => !c.addressed_round).length;
  const claimsForgottenRate = totalClaims > 0 ? forgottenClaims / totalClaims : null;

  let taxonomyMappedRatio: number | null = null;
  if (an && an.nodes.length > 0) {
    const mapped = an.nodes.filter(n => {
      const entryRefs = transcript
        .filter((e: { id?: string }) => e.id === n.source_entry_id)
        .flatMap((e: { taxonomy_refs?: { node_id: string }[] }) => e.taxonomy_refs ?? []);
      return entryRefs.length > 0;
    }).length;
    taxonomyMappedRatio = mapped / an.nodes.length;
  }

  const validations = (data.turn_validations ?? {}) as Record<string, unknown>;
  const totalTurns = turnEntries.length;
  let repetitionWarnings = 0;
  for (const v of Object.values(validations)) {
    const issues = (v as any)?.final?.issues ?? (v as any)?.attempts?.flatMap((a: any) => a.issues ?? []) ?? [];
    for (const issue of issues) {
      const text = typeof issue === 'string' ? issue : (issue as any)?.message ?? '';
      if (/repeat|repetition|same moves/i.test(text)) repetitionWarnings++;
    }
  }

  return {
    id: data.id as string,
    title: typeof data.title === 'string' && data.title
      ? data.title
      : typeof data.topic === 'string'
        ? data.topic
        : topic?.final ?? topic?.original ?? 'Untitled',
    created_at: data.created_at as string,
    updated_at: data.updated_at as string,
    phase: data.phase as string,
    topic_text: topic?.final ?? topic?.original ?? '',
    model: data.debate_model as string | undefined,
    turn_count: turnEntries.length,
    camps: campsFromTranscriptIn(BUILTIN_AI_CONTEXT, data.transcript) as DebateCamp[],
    app_version: typeof data.app_version === 'string' ? data.app_version : undefined,
    crux_addressed_ratio: cruxAddressedRatio,
    process_reward_mean: processRewardMean,
    claims_forgotten_rate: claimsForgottenRate,
    taxonomy_mapped_ratio: taxonomyMappedRatio,
    repetition_rate: totalTurns > 0 ? repetitionWarnings / totalTurns : null,
    ...extractInquiryFields(data),
    draft: draftListSummary(data.draft_test),
  };
}

/** The row for one debate, its camps named by the debate's own topic (t/3265). */
export function summaryFor(data: Record<string, unknown>, topicCtx: TopicContext): DebateSessionSummary {
  return { ...extractSummary(data), camps: campsFromTranscriptIn(topicCtx, data.transcript) as DebateCamp[] };
}

function readIndex(debatesDir: string): DebateIndex | null {
  const indexPath = path.join(debatesDir, INDEX_FILE);
  try {
    if (!fs.existsSync(indexPath)) return null;
    const raw = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as DebateIndex;
    if (raw.version !== INDEX_VERSION) return null;
    return raw;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-index', level: 'warn', message: 'debate index unreadable or invalid — returning null. err=' + String(err) });
    return null;
  }
}

function writeIndex(debatesDir: string, index: DebateIndex): void {
  const indexPath = path.join(debatesDir, INDEX_FILE);
  try {
    fs.writeFileSync(indexPath, JSON.stringify(index) + '\n', 'utf-8');
  } catch {
    // Non-fatal — listing still works, just won't be cached
  }
}

/** WARN and record a file the scan leaves out. Names only, never contents. */
function warnScanSkip(filePath: string, why: string): void {
  const message = `Debate scan: ${why}: ${path.basename(filePath)}`;
  console.warn(`[debate-index] ${message}`);
  getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-index', level: 'warn', message });
}

/**
 * t/2970, t/3010: this scan is a READ path. It never moves, rewrites or deletes a file. CLI output with a safe id whose `debate-{id}.json` name is free is
 * handled by where it sits: in `cli-runs/` it is COPIED to that name; directly in the debates folder it is listed IN PLACE, writing nothing. Returns the
 * listed file, or null to leave this one out. A delete of the debate must also remove the CLI original, or the next scan brings it back (lib/debate has
 * no delete of its own).
 */
function settleDebateFile(debatesDir: string, filePath: string, id: unknown): string | null {
  if (typeof id !== 'string' || !isSafeId(id)) {
    warnScanSkip(filePath, 'a file with no safe debate id was left in place and not listed');
    return null;
  }
  const target = path.join(debatesDir, `debate-${id}.json`);
  if (filePath === target) return target;
  const topLevel = path.resolve(path.dirname(filePath)) === path.resolve(debatesDir);
  if (topLevel && path.basename(filePath).startsWith('debate-')) {
    warnScanSkip(filePath, 'a debate file that is not where its id says was left in place and not listed');
    return null;
  }
  if (topLevel && !fs.existsSync(target)) return filePath;
  try {
    fs.copyFileSync(filePath, target, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    // The usual state after the first copy, so silent unless the two have since diverged.
    if (!fs.readFileSync(filePath).equals(fs.readFileSync(target))) warnScanSkip(filePath, 'a CLI debate file that differs from its stored debate was not listed');
    return null;
  }
  return target;
}

/**
 * The file holding debate `id`: `debate-{id}.json`, else the CLI file the index listed in place (t/3010). The canonical path when neither is known,
 * so the caller's "not found" names it. The caller validates `id`.
 */
export function debateFilePath(debatesDir: string, id: string): string {
  const canonical = path.join(debatesDir, `debate-${id}.json`);
  if (fs.existsSync(canonical)) return canonical;
  const source = readIndex(debatesDir)?.entries[id]?.source_file;
  return source ? path.join(debatesDir, path.basename(source)) : canonical;
}

/**
 * List debate sessions using a mtime-based summary index.
 * On first call or after new/changed files, reads only the changed files
 * and updates the index. Subsequent calls with no file changes read only
 * the small index file.
 */
export function listDebateSessionsIndexed(debatesDir: string, topicCtx: TopicContext = BUILTIN_AI_CONTEXT): DebateSessionSummary[] {
  if (!fs.existsSync(debatesDir)) return [];

  const scanDirs = [debatesDir];
  const cliRunsDir = path.join(debatesDir, 'cli-runs');
  if (fs.existsSync(cliRunsDir)) scanDirs.push(cliRunsDir);

  // Collect all debate files with their mtimes (cheap — no file reading)
  const fileEntries: { filePath: string; fileName: string; mtime: number }[] = [];
  for (const dir of scanDirs) {
    const files = fs.readdirSync(dir).filter((f: string) =>
      f.endsWith('.json') && f !== INDEX_FILE && !isDebateSidecarFile(f) && (f.startsWith('debate-') || f.endsWith('-debate.json'))
    );
    for (const f of files) {
      const filePath = path.join(dir, f);
      try {
        const stat = fs.statSync(filePath);
        fileEntries.push({ filePath, fileName: f, mtime: stat.mtimeMs });
      } catch (err) {
        warnScanSkip(filePath, `a file could not be read (${String(err)})`);
      }
    }
  }

  const existingIndex = readIndex(debatesDir);
  const indexEntries = existingIndex?.entries ?? {};
  const newEntries: Record<string, IndexEntry> = {};
  let indexDirty = false;
  const copied: NonNullable<DebateIndex['copied']> = {};

  for (const { filePath, mtime } of fileEntries) {
    const relative = path.relative(debatesDir, filePath);
    const done = existingIndex?.copied?.[relative];
    if (done?.mtime === mtime && fs.existsSync(path.join(debatesDir, `debate-${done.id}.json`))) {
      copied[relative] = done; // the stored file is listed in its own right
      continue;
    }

    // Check if we have a cached entry with matching mtime
    const cached = Object.values(indexEntries).find(e => {
      const expectedPath = path.join(debatesDir, e.source_file ?? `debate-${e.id}.json`);
      // t/3010: an in-place entry is stale once its debate has a stored file.
      const superseded = e.source_file !== undefined && fs.existsSync(path.join(debatesDir, `debate-${e.id}.json`));
      return expectedPath === filePath && e.file_mtime === mtime && !superseded;
    });

    if (cached && typeof cached.title === 'string') {
      newEntries[cached.id] = cached;
      continue;
    }

    // Read and parse only this file
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;

      const settled = settleDebateFile(debatesDir, filePath, data.id);
      // A CLI file whose debate is stored elsewhere: remember it. settleDebateFile has already checked the id is safe when the target exists.
      const stored = typeof data.id === 'string' && isSafeId(data.id) ? path.join(debatesDir, `debate-${data.id}.json`) : null;
      if (stored && stored !== filePath && fs.existsSync(stored) && !(path.dirname(filePath) === debatesDir && relative.startsWith('debate-'))) {
        copied[relative] = { mtime, id: data.id as string };
        indexDirty = true;
      }
      if (settled === null) continue;

      const summary = summaryFor(data, topicCtx);
      const finalMtime = settled !== filePath ? fs.statSync(settled).mtimeMs : mtime;
      const inPlace = path.basename(settled) !== `debate-${summary.id}.json`;
      newEntries[summary.id] = { ...summary, file_mtime: finalMtime, ...(inPlace ? { source_file: path.basename(settled) } : {}) };
      indexDirty = true;
    } catch (err) {
      warnScanSkip(filePath, `a file could not be read, parsed or copied; left in place (${String(err)})`);
    }
  }

  // Detect removed files
  if (Object.keys(indexEntries).length !== Object.keys(newEntries).length) {
    indexDirty = true;
  }

  if (indexDirty || !existingIndex) {
    writeIndex(debatesDir, { version: INDEX_VERSION, entries: newEntries, copied });
  }

  const summaries: DebateSessionSummary[] = Object.values(newEntries).map(
    ({ file_mtime: _, source_file: __, ...summary }) => summary,
  );
  summaries.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
  return summaries;
}

/**
 * Update the index for a single session after save.
 * Avoids a full rescan when we already have the session data.
 */
export function updateDebateIndexEntry(debatesDir: string, session: Record<string, unknown>, topicCtx: TopicContext = BUILTIN_AI_CONTEXT): void {
  const id = session.id as string;
  if (!id) return;

  const filePath = path.join(debatesDir, `debate-${id}.json`);
  let mtime: number;
  try {
    mtime = fs.statSync(filePath).mtimeMs;
  } catch {
    return;
  }

  const index = readIndex(debatesDir) ?? { version: INDEX_VERSION, entries: {} };
  const summary = summaryFor(session, topicCtx);
  index.entries[id] = { ...summary, file_mtime: mtime };
  writeIndex(debatesDir, index);
}
