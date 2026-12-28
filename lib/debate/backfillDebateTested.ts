#!/usr/bin/env npx tsx
/**
 * Phase 0b: Backfill debate-tested records over historical debate corpus.
 *
 * Usage:
 *   npx tsx lib/debate/backfillDebateTested.ts                # dry-run (report only)
 *   npx tsx lib/debate/backfillDebateTested.ts --write --data-root <clean data checkout> --debates-from <saved debates>   # write
 *   ... --entries new|corrections|both   # t/3657: which entries to add (default new: debates no record names yet; corrections: entries
 *                                          missing for debates already named). Each needs the PI's yes: BACKFILL-DEBATE-RECORDS.md
 *     (t/3559: a write names both places, and the debates folder may not be inside the data root written; AI topic only, t/3606)
 *   npx tsx lib/debate/backfillDebateTested.ts --list-unrecorded --data-root <clean data checkout> --debates-from <saved debates>  # t/3657: read only
 *   npx tsx lib/debate/backfillDebateTested.ts --figures-only  # t/3551: recompute every idea's testing_figures; adds no debate to any record (--write also needs --data-root)
 *
 * When to run it and what it needs before publishing: BACKFILL-DEBATE-RECORDS.md.
 * --topic-pack <dir> (else AI_TRIAD_TOPIC_PACK) names the topic; without it the run is the built-in AI topic. Another topic's camp files and
 * debates/ folder are read from its pack, and only its own debates that record the wording they used are counted (t/3326).
 * --write refuses a camp file with uncommitted edits, and never commits. A topic folder's own git settings can run a program, so another
 * topic's folder must pass the pack git policy (lib/topic/packGit.ts) before any git runs in it, and must be a git repository. A pack that
 * carries the AI topic's id is read and written in the data root, not in its own folder. Another topic's camp files and saved debates are read, and its camp files written,
 * through lib/topic/packFiles.ts, which follows no link out of the folder; and a link anywhere on the way to any of them refuses the write before the first one.
 *
 * Reads all debate-*.json sessions from <data>/debates/, calls harvestDebateTested
 * for sessions with argument_network data, and creates "cited" entries for sessions
 * that reference taxonomy nodes without AN analysis. Results are merged into
 * graph_attributes.debate_tested on each POV node.
 *
 * Tickets: t/1576, t/1578
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { harvestDebateTested, computeTierAndSortKey, setDescriptionHasher, categoryToBdiImpact, citedBasis, newestDate } from './debateTested.js';
import { computeDescriptionHash } from './debateTestedHash.js';
import { refreshTestingFigures } from './testingFigures.js';
import { auditDebateTestedLag, campRefFilter, collectSessionTaxonomyRefs, formatLagLine } from './harvestOnSave.js';
import type { HarvestResult } from './debateTested.js';
import type {
  PovNode,
  DebateTestedEntry,
  DebateTestedRecord,
} from './taxonomyTypes.js';
import type { ArgumentNetworkNode, ArgumentNetworkEdge } from './types.js';
import { resolveDataRoot } from './taxonomyLoader.js';
import { isBatchToolEntry, topicPackOf, type BatchTool } from './batchToolTopic.js';
import { selectTopic } from './topicSelect.js';
import { resolveRunDataRoot } from './runDataRoot.js';
import { ActionableError } from './errors.js';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';
import type { CampSlice } from './campSlice.js';
import { checkSessionTopic } from './sessionTopic.js';
import {
  BACKFILL_PARTS, findUnrecordedDebates, formatUnrecorded, listedDebateIds, missingEntries,
  type BackfillPart, type ListableSession, type UnrecordedDebate,
} from './unrecordedDebates.js';
import { runPackGit } from '../topic/packGit.js';
import { listPackDirSync, readPackFileSync, writePackFileSync } from '../topic/packFiles.js';

// Node entry point: configure the description hasher for the harvest writer.
// debateTested.ts stays crypto-free so it can be bundled into the renderer (t/1591).
setDescriptionHasher(computeDescriptionHash);

// ── Types ─────────────────────────────────────────────────────────────────

interface DebateSession {
  /** t/2855: the topic the debate was run under; absent in older debates. */
  topic_id?: string;
  /** t/3327: idea id to the hash of the wording this debate used. */
  idea_wording_hashes?: Record<string, string>;
  id: string;
  created_at?: string;
  app_version?: string;
  argument_network?: {
    nodes?: ArgumentNetworkNode[];
    edges?: ArgumentNetworkEdge[];
  };
  transcript?: Array<{
    speaker?: string;
    taxonomy_refs?: Array<string | { node_id: string }>;
  }>;
}

interface PovFile {
  pov: string;
  nodes: PovNode[];
  [key: string]: unknown;
}

interface BackfillStats {
  sessionsProcessed: number;
  sessionsSkipped: number;
  sessionsWithAN: number;
  sessionsWithoutAN: number;
  entriesCreated: number;
  entriesDeduplicated: number;
  nodesUpdated: Set<string>;
  verdictCounts: Record<string, number>;
}

// ── Helpers ───────────────────────────────────────────────────────────────

function derivePipelineVersion(session: DebateSession): string {
  if (session.app_version) {
    const date = session.created_at?.slice(0, 10) ?? 'unknown';
    return `backfill-v${session.app_version}-${date}`;
  }
  return 'pre-instrumentation';
}

function extractDateFromSession(session: DebateSession): string {
  if (session.created_at) {
    return session.created_at.slice(0, 10);
  }
  return '1970-01-01';
}

function extractPovTaxonomyRefs(anNodes: ArgumentNetworkNode[], isCampRef: (id: string) => boolean): string[] {
  const refs = new Set<string>();
  for (const node of anNodes) {
    for (const ref of node.taxonomy_refs ?? []) {
      const nodeId = typeof ref === 'string' ? ref : (ref as { node_id: string }).node_id;
      if (isCampRef(nodeId)) {
        refs.add(nodeId);
      }
    }
  }
  return [...refs];
}


function nodeHasDebateEntry(node: PovNode, debateId: string): boolean {
  const record = node.graph_attributes?.debate_tested?.record;
  if (!record?.length) return false;
  return record.some((e: DebateTestedEntry) => e.debate_id === debateId);
}

function createCitedEntry(
  debateId: string,
  date: string,
  pipelineVersion: string,
  basis: DebateTestedEntry['basis'],
): DebateTestedEntry {
  return {
    debate_id: debateId,
    date,
    pipeline_version: pipelineVersion,
    verdict: 'cited',
    strongest_attack_encountered: null,
    claim_outcomes: { thrived: 0, survived: 0, died: 0 },
    concession: null,
    basis,
  };
}

function mergeCitedEntry(
  entry: DebateTestedEntry,
  existing: DebateTestedRecord | undefined,
  description: string,
): DebateTestedRecord {
  const record = [...(existing?.record ?? []), entry];
  const revisions = [...(existing?.revisions ?? [])];
  const engagements = (existing?.engagements ?? 0) + 1;
  const { tier, sort_key } = computeTierAndSortKey(record, revisions);

  return {
    tier,
    sort_key,
    engagements,
    challenges: existing?.challenges ?? 0,
    held: existing?.held ?? 0,
    weakened: existing?.weakened ?? 0,
    revisions,
    last_tested: newestDate(record, existing),
    description_hash: existing?.description_hash ?? computeDescriptionHash(description),
    record,
  };
}

// ── Main ──────────────────────────────────────────────────────────────────

const TOOL: BatchTool = {
  goal: 'Backfill debate_tested records into the taxonomy files',
  scope: 'this backfill reads and writes the named topic\'s camp files',
  location: 'backfillDebateTested.runBackfill',
  nextSteps: ['Give --topic-pack the directory that holds the topic\'s topic.json, or leave it out for the AI topic'],
};

/** Where one topic's camp files and saved debates are. The AI topic keeps its paths under the data root; another reads its own pack (t/3326). */
function layoutOf(topic: CampSlice | TopicContext, repoRoot: string, debatesFrom?: string): { taxonomyDir: string; campFiles: string[]; debatesDir: string; files: CampFiles } {
  if (topic.id === BUILTIN_AI_CONTEXT.id) {
    const dataRoot = resolveDataRoot(repoRoot);
    const taxonomyDir = path.join(dataRoot, 'taxonomy', 'Origin');
    const campFiles = ['accelerationist.json', 'safetyist.json', 'skeptic.json'];
    return { taxonomyDir, campFiles, debatesDir: debatesFrom ?? path.join(dataRoot, 'debates'), files: DATA_ROOT_FILES };
  }
  if (!('hasPackLayout' in topic) || !topic.hasPackLayout) {
    throw new ActionableError({
      goal: TOOL.goal,
      problem: `topic '${topic.id}' was given without its pack, so its files can't be found`,
      location: TOOL.location,
      nextSteps: TOOL.nextSteps,
    });
  }
  return {
    taxonomyDir: topic.resolve(topic.taxonomyDir),
    campFiles: topic.camps.map(c => c.taxonomyFile),
    debatesDir: path.join(resolveRunDataRoot(topic, () => repoRoot)!, 'debates'),
    files: packCampFiles(topic.packRoot),
  };
}

/** Another topic than AI counts only debates that say which topic they are and which wording they used. */
function lacksWording(session: DebateSession, topicId: string): string | null {
  if (topicId === BUILTIN_AI_CONTEXT.id) return null;
  if (!session.topic_id) return 'debate with no topic id';
  return session.idea_wording_hashes ? null : 'debate does not record the wording of the ideas it used (t/3327)';
}

/** The saved debates, oldest name first. The AI topic must have a debates folder. */
function listSessionFiles(debatesDir: string, files: CampFiles): string[] {
  return files.list(debatesDir).filter(f => f.startsWith('debate-') && f.endsWith('.json')).sort();
}

/** What the wording step keeps of a debate. Not the debate itself: all of them together do not fit in memory. */
type Wording = Pick<DebateSession, 'created_at' | 'idea_wording_hashes'>;

/** The newest of the debates in an idea's record that recorded its wording. */
function newestRecordedHash(node: PovNode, sessions: ReadonlyMap<string, Wording>): string | undefined {
  let newest: { at: string; hash: string } | undefined;
  for (const entry of node.graph_attributes?.debate_tested?.record ?? []) {
    const session = sessions.get(entry.debate_id);
    const hash = session?.idea_wording_hashes?.[node.id];
    const at = session?.created_at ?? '';
    if (hash && (!newest || at >= newest.at)) newest = { at, hash };
  }
  return newest?.hash;
}

/** t/3326: each record takes the wording hash of the newest debate in it that recorded one, so a later rewording shows as stale. */
function applyRecordedWording(nodes: Iterable<PovNode>, sessions: ReadonlyMap<string, Wording>, changed: Set<string>): void {
  for (const node of nodes) {
    const record = node.graph_attributes?.debate_tested;
    if (!record) continue;
    const hash = newestRecordedHash(node, sessions);
    if (!hash || hash === record.description_hash) continue;
    record.description_hash = hash;
    changed.add(node.id);
  }
}

/**
 * t/3559: every record's tier is worked out again by the current rule, not only those this run added to, and so is its
 * last-tested date (t/3641). A figures-only run leaves both.
 */
function recalculateTiers(nodes: ReadonlyMap<string, PovNode>, changed: Set<string>, figuresOnly?: boolean): void {
  if (figuresOnly) return;
  for (const [id, node] of nodes) {
    const record = node.graph_attributes?.debate_tested;
    if (!record || !categoryToBdiImpact(node.category)) continue;
    const { tier, sort_key } = computeTierAndSortKey(record.record ?? [], record.revisions ?? []);
    const last_tested = newestDate(record.record ?? [], record);
    if (tier === record.tier && sort_key === record.sort_key && last_tested === record.last_tested) continue;
    Object.assign(record, { tier, sort_key, last_tested });
    changed.add(id);
  }
}

/** t/3551: after any harvest, so the figures count the record about to be written; every BDI idea (t/3559). */
function refreshFigures(nodes: ReadonlyMap<string, PovNode>): void {
  const now = new Date();
  let refreshed = 0;
  for (const node of nodes.values()) {
    if (!categoryToBdiImpact(node.category) || !refreshTestingFigures(node, now)) continue;
    refreshed++;
  }
  console.log(`Testing figures refreshed: ${refreshed}`);
}

/** The debates to read into the record: none for a figures-only run. */
function debatesToHarvest(debatesDir: string, files: CampFiles, figuresOnly?: boolean): string[] {
  return figuresOnly ? [] : listSessionFiles(debatesDir, files);
}

/** How a run reads its saved debates and camp files, and writes the camp files. */
interface CampFiles {
  read(file: string): string;
  /** The names in a folder; an empty list where there is no folder to read. */
  list(dir: string): string[];
  /** Refuses, before the first write, a target that must not be written through. */
  checkTargets(files: readonly string[]): void;
  /** git status of one file about to be written; null where there is nothing to check. */
  statusOf(file: string): Promise<string | null>;
  write(file: string, text: string): void;
}

/** The AI topic's files, in the data root. */
const DATA_ROOT_FILES: CampFiles = {
  read: file => fs.readFileSync(file, 'utf-8'),
  list: dir => fs.readdirSync(dir),
  checkTargets: () => {},
  statusOf: async file => gitStatusOf(file),
  write: (file, text) => fs.writeFileSync(file, text, 'utf-8'),
};

/** A topic folder's files may be anyone's work: a link can point anywhere, so they go through the pack file module. */
function packCampFiles(packRoot: string): CampFiles {
  const packPath = (file: string) => path.relative(packRoot, file).split(path.sep).join('/');
  return {
    read(file) {
      const bytes = readPackFileSync(packRoot, packPath(file));
      if (bytes) return bytes.toString('utf-8');
      throw new ActionableError({ goal: TOOL.goal, problem: `${file} is not there`, location: TOOL.location, nextSteps: TOOL.nextSteps });
    },
    // A new topic has no debates folder until its first debate.
    list: dir => listPackDirSync(packRoot, packPath(dir)) ?? [],
    checkTargets: files => files.forEach(file => assertNoLink(packRoot, packPath(file))),
    statusOf: file => packStatusOf(packRoot, file),
    write: (file, text) => writePackFileSync(packRoot, packPath(file), text),
  };
}

/** The writer refuses a link too, but only as it reaches each file; this looks at them all before any is written. */
function assertNoLink(packRoot: string, packPath: string): void {
  let current = packRoot;
  for (const segment of packPath.split('/')) {
    current = path.join(current, segment);
    if (!fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
    throw new ActionableError({
      goal: TOOL.goal,
      problem: `${packPath} has a link on its path, and nothing is written through a link`,
      location: 'backfillDebateTested.runBackfill --write',
      nextSteps: ['Replace the link in the topic folder with the file or folder itself, then run the backfill again.'],
    });
  }
}

/** git status of one file in a topic folder, through the checked reader: it refuses a folder that fails the policy or is no repository. */
async function packStatusOf(packRoot: string, file: string): Promise<string> {
  const run = await runPackGit(packRoot, ['status', '--porcelain', '--', path.relative(packRoot, file).split(path.sep).join('/')]);
  if (run.code === 0) return run.stdout;
  throw new ActionableError({
    goal: TOOL.goal,
    problem: `git could not say whether ${file} has uncommitted edits (exit ${run.code})`,
    location: 'backfillDebateTested.runBackfill --write',
    nextSteps: ['Run `git status` in the topic folder, fix what it reports, then run the backfill again.'],
  });
}

/** git status of one data-root file. Null where no git repository holds it: there is nothing to check. */
function gitStatusOf(file: string): string | null {
  try {
    return execFileSync('git', ['status', '--porcelain', '--', path.basename(file)], { cwd: path.dirname(file), encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch (err) {
    if (/not a git repository/i.test((err as Error).message)) return null;
    throw err;
  }
}

/** Refuses when a file about to be written has edits git has not committed, or when git cannot say (t/3279). */
async function assertNoUncommittedEdits(files: readonly string[], statusOf: CampFiles['statusOf']): Promise<void> {
  for (const file of files) {
    const status = await statusOf(file);
    if (status === null) {
      console.warn(`WARN: ${file} is in no git repository; writing without the uncommitted-edit check`);
      continue;
    }
    if (status.trim() === '') continue;
    throw new ActionableError({
      goal: TOOL.goal,
      problem: `${file} has uncommitted edits`,
      location: 'backfillDebateTested.runBackfill --write',
      nextSteps: ['Commit or undo the edits to the camp files, then run the backfill again.'],
    });
  }
}

/** Why a saved debate could not be read: a refused link says so, anything that will not parse is bad JSON. */
const readProblem = (err: unknown): string => (err instanceof SyntaxError ? 'invalid JSON' : (err as Error).message);

/** Why a saved debate is left out, or null. t/2937: the topic belongs to each debate, and one of another topic never writes into these camp files. */
function skipReason(session: DebateSession, topicId: string): string | null {
  if (!session.id) return 'no session id';
  if (!checkSessionTopic(session, topicId, 'backfillDebateTested').ok) return `debate of topic ${session.topic_id}`;
  return lacksWording(session, topicId);
}

/** Every camp file of the topic, and every idea in them by id. */
function loadCamps(taxonomyDir: string, campFiles: readonly string[], files: CampFiles): { povFiles: Map<string, PovFile>; nodeMap: Map<string, PovNode> } {
  const povFiles: Map<string, PovFile> = new Map();
  const nodeMap: Map<string, PovNode> = new Map();
  for (const filename of campFiles) {
    const data: PovFile = JSON.parse(files.read(path.join(taxonomyDir, filename)));
    povFiles.set(filename, data);
    for (const node of data.nodes) nodeMap.set(node.id, node);
  }
  return { povFiles, nodeMap };
}

/** t/3657: the saved debates a backfill would add entries for. Reads only; counts the debates the backfill counts. */
export function listUnrecorded(repoRoot: string, topic: CampSlice | TopicContext, debatesFrom?: string): UnrecordedDebate[] {
  const { taxonomyDir, campFiles, debatesDir, files } = layoutOf(topic, repoRoot, debatesFrom);
  const { nodeMap } = loadCamps(taxonomyDir, campFiles, files);
  const sessions: Array<{ file: string; session: ListableSession }> = [];
  for (const file of listSessionFiles(debatesDir, files)) {
    let session: DebateSession & ListableSession;
    try {
      session = JSON.parse(files.read(path.join(debatesDir, file)));
    } catch (err) {
      console.warn(`WARN: ${file} is left out of the list: ${readProblem(err)}`);
      continue;
    }
    // Only what the listing reads is kept: all the debates together do not fit in memory.
    if (skipReason(session, topic.id)) continue;
    const { id, title, phase, created_at } = session;
    const refsOnly = (turns: ReadonlyArray<{ taxonomy_refs?: Array<string | { node_id: string }>; type?: string }> = []) =>
      turns.map(t => ({ taxonomy_refs: t.taxonomy_refs, type: t.type }));
    sessions.push({ file, session: { id, title, phase, created_at, transcript: [...refsOnly(session.transcript), ...refsOnly(session.argument_network?.nodes)] } });
  }
  return findUnrecordedDebates(nodeMap, sessions, topic);
}

/** Whether a debate's entries belong to the part this run was not asked for; says so when that leaves entries out. */
function inOtherPart(
  file: string, debateId: string, refs: readonly string[], part: BackfillPart,
  listed: ReadonlySet<string>, nodeMap: ReadonlyMap<string, PovNode>, left: { debates: number; entries: number },
): boolean {
  if (part === 'both' || listed.has(debateId) === (part === 'corrections')) return false;
  const missing = missingEntries(nodeMap, debateId, refs);
  if (missing > 0) {
    console.log(`  LEFT OUT ${file}: ${missing} entries, ${listed.has(debateId) ? 'a debate already in a record' : 'a new debate'}`);
    left.debates++;
    left.entries += missing;
  }
  return true;
}

function reportPart(part: BackfillPart, left: { debates: number; entries: number }): void {
  console.log(`Entries added: ${part === 'both' ? 'new debates and corrections' : part} (--entries)`);
  console.log(`Left out: ${left.entries} entries of ${left.debates} debates`);
}

/** The `--entries` choice of a command line; a run that names none adds new debates only. */
export function backfillPart(argv: readonly string[]): BackfillPart {
  const at = argv.indexOf('--entries');
  if (at < 0) return 'new';
  const value = argv[at + 1];
  const part = BACKFILL_PARTS.find(p => p === value);
  if (part) return part;
  throw placesError(`--entries takes ${BACKFILL_PARTS.join(', ')}, not '${value ?? ''}'`);
}

/**
 * @param topic The topic to backfill: the built-in AI one, or a pack's full context (t/3326).
 * @param figuresOnly Add nothing to any record; only recompute the testing figures (t/3551).
 * @param debatesFrom Read the saved debates from this folder instead of the data root's (t/3559; the AI topic only).
 * @param part Which entries to add (t/3657); the default leaves debates already in a record as they are.
 */
export async function runBackfill(repoRoot: string, writeMode: boolean, topic: CampSlice | TopicContext, figuresOnly?: boolean, debatesFrom?: string, part: BackfillPart = 'new'): Promise<BackfillStats> {
  const { taxonomyDir, campFiles, debatesDir, files } = layoutOf(topic, repoRoot, debatesFrom);
  const isCampRef = campRefFilter(topic);
  const counted = new Map<string, Wording>();

  const { povFiles, nodeMap } = loadCamps(taxonomyDir, campFiles, files);

  console.log(`Loaded ${nodeMap.size} taxonomy nodes from ${povFiles.size} POV files`);

  // Collect tier distribution before backfill (all three BDI categories; situation
  // nodes coerce to undefined via categoryToBdiImpact and are excluded — t/1660).
  const tiersBefore: Record<string, number> = { untested: 0, cited: 0, contested: 0, well_tested: 0 };
  for (const node of nodeMap.values()) {
    if (!categoryToBdiImpact(node.category)) continue;
    const tier = node.graph_attributes?.debate_tested?.tier ?? 'untested';
    tiersBefore[tier] = (tiersBefore[tier] ?? 0) + 1;
  }

  // Taken before anything is added: which debates the records already name.
  const listed = listedDebateIds(nodeMap);
  const left = { debates: 0, entries: 0 };

  // Find debate session files
  const sessionFiles = debatesToHarvest(debatesDir, files, figuresOnly);

  console.log(`Found ${sessionFiles.length} debate session files\n`);

  const stats: BackfillStats = {
    sessionsProcessed: 0,
    sessionsSkipped: 0,
    sessionsWithAN: 0,
    sessionsWithoutAN: 0,
    entriesCreated: 0,
    entriesDeduplicated: 0,
    nodesUpdated: new Set(),
    verdictCounts: {},
  };

  for (const file of sessionFiles) {
    let session: DebateSession;
    try {
      session = JSON.parse(files.read(path.join(debatesDir, file)));
    } catch (err) {
      console.log(`  SKIP ${file}: ${readProblem(err)}`);
      stats.sessionsSkipped++;
      continue;
    }

    const skip = skipReason(session, topic.id);
    if (skip) {
      console.log(`  SKIP ${file}: ${skip}`);
      stats.sessionsSkipped++;
      continue;
    }

    counted.set(session.id, { created_at: session.created_at, idea_wording_hashes: session.idea_wording_hashes });
    const debateId = session.id;
    const date = extractDateFromSession(session);
    const pipelineVersion = derivePipelineVersion(session);
    const anNodes = session.argument_network?.nodes ?? [];
    const anEdges = session.argument_network?.edges ?? [];
    const hasAN = anNodes.length > 0;

    // All POV refs this session touches — union of AN + transcript, deduped.
    // The shared helper ensures backfill and auditDebateTestedLag agree on coverage (t/3331).
    const allRefs = collectSessionTaxonomyRefs(session, topic);
    if (inOtherPart(file, debateId, allRefs, part, listed, nodeMap, left)) continue;

    if (hasAN) {
      stats.sessionsWithAN++;

      // AN harvest: nodes in the argument network get full strength/verdict data.
      const povNodeIds = extractPovTaxonomyRefs(anNodes, isCampRef);
      const results = harvestDebateTested({
        debateId,
        date,
        pipelineVersion,
        anNodes,
        anEdges: anEdges as ArgumentNetworkEdge[],
        injectionManifest: { povNodeIds },
        taxonomyNodes: nodeMap,
        refinedNodeIds: new Set(),
      });

      let created = 0;
      let deduped = 0;
      const harvestedByAN = new Set<string>();
      for (const result of results) {
        if (nodeHasDebateEntry(nodeMap.get(result.nodeId)!, debateId)) {
          deduped++;
          continue;
        }
        const node = nodeMap.get(result.nodeId)!;
        if (!node.graph_attributes) node.graph_attributes = {};
        node.graph_attributes.debate_tested = result.updatedRecord;
        stats.nodesUpdated.add(result.nodeId);
        stats.verdictCounts[result.entry.verdict] = (stats.verdictCounts[result.entry.verdict] ?? 0) + 1;
        created++;
        harvestedByAN.add(result.nodeId);
      }

      // Cited entries for transcript refs not covered by AN harvest (t/3331).
      for (const nodeId of allRefs) {
        if (harvestedByAN.has(nodeId)) continue;
        const node = nodeMap.get(nodeId);
        if (!node || !categoryToBdiImpact(node.category)) continue;
        if (nodeHasDebateEntry(node, debateId)) { deduped++; continue; }
        const entry = createCitedEntry(debateId, date, pipelineVersion, citedBasis(anNodes));
        const existing = node.graph_attributes?.debate_tested;
        const updatedRecord = mergeCitedEntry(entry, existing, node.description);
        if (!node.graph_attributes) node.graph_attributes = {};
        node.graph_attributes.debate_tested = updatedRecord;
        stats.nodesUpdated.add(nodeId);
        stats.verdictCounts['cited'] = (stats.verdictCounts['cited'] ?? 0) + 1;
        created++;
      }

      stats.entriesCreated += created;
      stats.entriesDeduplicated += deduped;
      if (created > 0 || deduped > 0) {
        console.log(`  ${file}: AN harvest — ${created} entries created, ${deduped} deduped`);
      }
    } else {
      // No argument_network — cited entries for all BDI refs (transcript or AN union = transcript here).
      // Situation nodes (sit-*/cc-*) coerce to undefined via categoryToBdiImpact, excluded (t/1660).
      const bdiRefs = allRefs.filter(ref => {
        const node = nodeMap.get(ref);
        return node ? !!categoryToBdiImpact(node.category) : false;
      });

      if (bdiRefs.length === 0) {
        stats.sessionsWithoutAN++;
        stats.sessionsSkipped++;
        continue;
      }

      stats.sessionsWithoutAN++;
      let created = 0;
      let deduped = 0;

      for (const nodeId of bdiRefs) {
        const node = nodeMap.get(nodeId)!;
        if (nodeHasDebateEntry(node, debateId)) { deduped++; continue; }
        const entry = createCitedEntry(debateId, date, pipelineVersion, citedBasis(anNodes));
        const existing = node.graph_attributes?.debate_tested;
        const updatedRecord = mergeCitedEntry(entry, existing, node.description);
        if (!node.graph_attributes) node.graph_attributes = {};
        node.graph_attributes.debate_tested = updatedRecord;
        stats.nodesUpdated.add(nodeId);
        stats.verdictCounts['cited'] = (stats.verdictCounts['cited'] ?? 0) + 1;
        created++;
      }
      stats.entriesCreated += created;
      stats.entriesDeduplicated += deduped;
      if (created > 0 || deduped > 0) {
        console.log(`  ${file}: transcript-only — ${created} cited entries, ${deduped} deduped`);
      }
    }

    stats.sessionsProcessed++;
  }

  applyRecordedWording(nodeMap.values(), counted, stats.nodesUpdated);
  recalculateTiers(nodeMap, stats.nodesUpdated, figuresOnly);
  refreshFigures(nodeMap);

  // Compute tier distribution after backfill
  const tiersAfter: Record<string, number> = { untested: 0, cited: 0, contested: 0, well_tested: 0 };
  for (const node of nodeMap.values()) {
    if (!categoryToBdiImpact(node.category)) continue;
    const tier = node.graph_attributes?.debate_tested?.tier ?? 'untested';
    tiersAfter[tier] = (tiersAfter[tier] ?? 0) + 1;
  }

  // Summary report
  console.log('\n' + '='.repeat(60));
  console.log('BACKFILL SUMMARY');
  console.log('='.repeat(60));
  console.log(`Sessions processed: ${stats.sessionsProcessed}`);
  console.log(`  With argument_network: ${stats.sessionsWithAN}`);
  console.log(`  Without (transcript-only): ${stats.sessionsWithoutAN}`);
  console.log(`  Skipped: ${stats.sessionsSkipped}`);
  console.log(`Entries created: ${stats.entriesCreated}`);
  console.log(`Entries deduplicated: ${stats.entriesDeduplicated}`);
  reportPart(part, left);
  console.log(`Nodes updated: ${stats.nodesUpdated.size}`);
  console.log(`\nVerdict distribution:`);
  for (const [verdict, count] of Object.entries(stats.verdictCounts).sort()) {
    console.log(`  ${verdict}: ${count}`);
  }
  console.log(`\nTier distribution (all BDI categories):`);
  console.log(`  ${'Tier'.padEnd(14)} ${'Before'.padEnd(8)} ${'After'.padEnd(8)} Delta`);
  for (const tier of ['untested', 'cited', 'contested', 'well_tested'] as const) {
    const before = tiersBefore[tier] ?? 0;
    const after = tiersAfter[tier] ?? 0;
    const delta = after - before;
    console.log(`  ${tier.padEnd(14)} ${String(before).padEnd(8)} ${String(after).padEnd(8)} ${delta >= 0 ? '+' : ''}${delta}`);
  }

  // Lag audit: nodes cited in debates but lacking a debate_tested record.
  // A persistent non-zero lag with harvest-on-save enabled (t/3330) signals
  // the harvest is silently failing — treat as an alertable condition.
  const lag = auditDebateTestedLag(nodeMap, debatesDir, topic.id, topic, s => lacksWording(s as DebateSession, topic.id) === null, files);
  console.log(`\nDebate-tested lag check (cited in debates, no record):`);
  console.log(formatLagLine(sessionFiles.length, lag));
  if (lag.lag > 0) {
    console.log(`  Lagging node IDs (first 10): ${lag.lagNodeIds.slice(0, 10).join(', ')}`);
  }

  if (writeMode) {
    console.log('\nWriting updated taxonomy files...');
    const targets = campFiles.map(f => path.join(taxonomyDir, f));
    files.checkTargets(targets);
    await assertNoUncommittedEdits(targets, files.statusOf);
    for (const [filename, data] of povFiles) {
      const filePath = path.join(taxonomyDir, filename);
      files.write(filePath, JSON.stringify(data, null, 2) + '\n');
      console.log(`  Wrote ${filename}`);
    }
    console.log('Done.');
  } else {
    console.log('\n[DRY RUN] No files written. Use --write to apply changes.');
  }

  return stats;
}

// ── Where a run reads and writes ─────────────────────────────────────────

const placesError = (problem: string): ActionableError => new ActionableError({
  goal: TOOL.goal, problem, location: 'backfillDebateTested.backfillPlaces',
  nextSteps: ['--data-root <clean data checkout> names the camp files to write; --debates-from <folder of saved debates> is only read.'],
});

function folderAfter(argv: readonly string[], flag: string): string | undefined {
  const at = argv.indexOf(flag);
  if (at < 0) return undefined;
  const value = argv[at + 1];
  if (!value || value.startsWith('--')) throw placesError(`${flag} has no folder`);
  const full = path.resolve(value);
  if (!fs.existsSync(full)) throw placesError(`${flag} ${full} does not exist`);
  return fs.realpathSync(full);
}

const isInside = (folder: string, of: string): boolean => !path.relative(of, folder).startsWith('..') && !path.isAbsolute(path.relative(of, folder));

/**
 * The two places of a run (t/3559#7). A run that writes must name the data root it writes and, when it adds debates, the folder it reads
 * them from, which may not be inside that data root: so no write lands in the folder the debates came from. Both are the built-in AI
 * topic's; another topic is read and written in its own folder, so naming either one there is refused (t/3606).
 */
export function backfillPlaces(argv: readonly string[], topicId: string = BUILTIN_AI_CONTEXT.id): { dataRoot?: string; debatesFrom?: string } {
  if (topicId !== BUILTIN_AI_CONTEXT.id) {
    if (!argv.includes('--data-root') && !argv.includes('--debates-from')) return {};
    throw placesError(`topic '${topicId}' is read and written in its own folder, so --data-root and --debates-from do not apply`);
  }
  const dataRoot = folderAfter(argv, '--data-root');
  const debatesFrom = folderAfter(argv, '--debates-from');
  if (argv.includes('--write') && argv.includes('--list-unrecorded')) throw placesError('--list-unrecorded only reads; leave out --write');
  if (!argv.includes('--write')) return { dataRoot, debatesFrom };
  if (!dataRoot) throw placesError('--write needs --data-root');
  if (argv.includes('--figures-only')) return { dataRoot };
  if (!debatesFrom) throw placesError('--write needs --debates-from');
  if (isInside(debatesFrom, dataRoot)) throw placesError(`the debates folder ${debatesFrom} is inside the data root to be written`);
  return { dataRoot, debatesFrom };
}

// ── CLI entry point ───────────────────────────────────────────────────────

if (isBatchToolEntry('backfillDebateTested')) {
  // t/3326: --topic-pack or AI_TRIAD_TOPIC_PACK names the topic; a pack that does not load stops the run.
  const { ctx: topic } = await selectTopic(topicPackOf(process.argv.slice(2), process.env, TOOL), process.cwd());
  const writeMode = process.argv.includes('--write');
  const repoRoot = path.resolve(import.meta.dirname ?? '.', '..', '..');
  const places = backfillPlaces(process.argv.slice(2), topic.id);
  if (places.dataRoot) process.env.AI_TRIAD_DATA_ROOT = places.dataRoot;
  console.log(`Repo root: ${repoRoot}`);
  if (places.debatesFrom) console.log(`Debates read from: ${places.debatesFrom}`);
  if (process.argv.includes('--list-unrecorded')) {
    console.log(formatUnrecorded(listUnrecorded(repoRoot, topic, places.debatesFrom)));
  } else {
    console.log(`Mode: ${writeMode ? 'WRITE' : 'DRY RUN'}\n`);
    await runBackfill(repoRoot, writeMode, topic, process.argv.includes('--figures-only'), places.debatesFrom, backfillPart(process.argv.slice(2)));
  }
}
