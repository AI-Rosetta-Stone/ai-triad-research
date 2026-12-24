// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Load taxonomy data from the filesystem for the CLI debate runner.
 * Resolves data root via .aitriad.json, loads all POV files, edges, embeddings, and policy registry.
 */

import fs from 'fs';
import path from 'path';
import type { PovNode, SituationNode, EdgesFile } from './taxonomyTypes.js';
import type { PolicyRef, SituationStatements } from './taxonomyContext.js';
import { ActionableError } from './errors.js';
import { parseNpy, extractNodeVectors } from '../npy.js';
import { topicSafePath } from './topicSafePath.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { stripDataUris } from './stripDataUris.js';
import { fetchUrlForPrompt } from '../url-fetch/fetchUrlForPrompt.js';
import { buildSupersessionIndex } from './supersession.js';
import { repairSnapshotMojibake } from '../sanitize/repairSnapshotMojibake.js';
import { BUILTIN_AI_CONTEXT, assertPackDir, type TopicContext } from '../topic/browser.js';

// ── Types ────────────────────────────────────────────────

/**
 * The two reads `loadTaxonomyForReader` needs. Structural on purpose: lib/topic/reader.ts is a Node entry (node:fs) the renderer must never reach (depcruise
 * renderer-not-to-topic-node-entries, t/1970), and the renderer imports this module, so even a type import of it is refused. A lib/topic `TopicByteReader` satisfies it.
 */
export interface TaxonomyByteReader {
  /** The text of a pack-relative path, or null when it does not exist. */
  readText(packPath: string, opts?: { ref?: string }): Promise<string | null>;
  /** The bytes of a pack-relative path, or null when it does not exist. */
  readBytes(packPath: string, opts?: { ref?: string }): Promise<Uint8Array | null>;
}

export interface LineageCategoryData {
  /** Lineage name → { l1 category, l2 cluster } mapping. */
  mapping: Record<string, { l1: string; l2: string }>;
  /** Level 2 cluster definitions with labels. */
  level2_categories: { id: string; label: string; l1_parent: string; member_count: number }[];
}

export interface NodeEmbedding {
  pov: string;
  vector: number[];
  vectors?: number[][];
}

export interface LoadedTaxonomy {
  /** Selectable POV nodes only (no superseded_by). */
  accelerationist: { nodes: PovNode[] };
  /** Selectable POV nodes only (no superseded_by). */
  safetyist: { nodes: PovNode[] };
  /** Selectable POV nodes only (no superseded_by). */
  skeptic: { nodes: PovNode[] };
  /** Selectable situation nodes only (no superseded_by) (t/4872). */
  situations: { nodes: SituationNode[] };
  /** Selectable edge set — both source and target are non-superseded. Default for all consumers. */
  edges: EdgesFile | null;
  /** Full edge set including edges to/from superseded nodes. Use for history, display and QBAF readers. */
  allEdges: EdgesFile | null;
  /** Embeddings for selectable nodes only. Superseded node embeddings are excluded. */
  embeddings: Record<string, NodeEmbedding>;
  /**
   * Synthetic statement texts per node (t/4644), row-aligned with embeddings[nodeId].vectors —
   * non-pruned corpus_<pov>.json entries, same grouping order as generate_corpus.py's export.
   * Absent (undefined) when no synthetic corpus is present; callers must treat that as "no
   * synthetic grounding available" rather than an error.
   */
  syntheticStatements?: Record<string, string[]>;
  policyRegistry: PolicyRef[];
  /** Lineage category data (L1 + L2 cluster mapping). Absent if file not found. */
  lineageCategories?: LineageCategoryData;
  /**
   * All nodes by ID including superseded — POV AND situation nodes combined (t/4872), so a
   * cited id of either kind resolves consistently. Use `.get(id)` when you need the exact
   * stored node (historical debate citations, audit trails — the node as it was when cited).
   * Never use it to pick a node for new reasoning; use resolveNode instead.
   */
  allNodesById: Map<string, PovNode | SituationNode>;
  /**
   * Resolve a node ID to its canonical survivor for new attribution and reasoning.
   * - Non-superseded node: returns itself.
   * - Superseded node with a valid chain to a non-superseded node: returns the chain endpoint.
   * - Superseded node in a cycle, with a dangling target, or with a cross-kind target (a
   *   situation pointing at a POV id or vice versa, t/4872): returns the node itself (WARN at load).
   * - Unknown ID: returns undefined.
   *
   * Contrast with allNodesById.get(id): that returns the exact stored node for historical lookup;
   * resolveNode follows the chain to give the current canonical node for new reasoning.
   */
  resolveNode: (id: string) => PovNode | SituationNode | undefined;
}

// The legacy camp keys live in legacyCampKeys.ts (import-free, so the renderer-reachable campAccessors.ts need not import this file); re-exported here.
export { LEGACY_CAMP_KEYS, type LegacyCampKey } from './legacyCampKeys.js';
import { LEGACY_CAMP_KEYS, type LegacyCampKey } from './legacyCampKeys.js';

/**
 * A taxonomy loaded for ANY topic (phase 2, t/2063; PA ruling t/2063#5): the same content as LoadedTaxonomy, but the camps are one ordinary enumerable map by camp key, in the
 * topic's declared order, instead of the three named fields. Serialises, spreads and clones like any plain object. loadTaxonomyIn returns it; the legacy shape comes
 * from it only through legacyTaxonomy, and only for a topic whose camps are the three the legacy shape holds.
 */
export type TopicTaxonomy = Omit<LoadedTaxonomy, LegacyCampKey> & {
  /** The id of the topic this taxonomy was loaded for (t/1967): a function that takes a taxonomy and a context can check they are the same topic. Not recorded by the load baseline. */
  topicId: string;
  /** Selectable nodes (no superseded_by) of each camp, by camp key. */
  camps: Record<string, { nodes: PovNode[] }>;
};

/**
 * The taxonomy a debate reads (t/2764): a topic's, or the legacy three-field shape until 3 B removes it (tests and the deprecated loaders still make it). The engine
 * and its pipelines read the camps only through campAccessors, and every other field the two shapes share, so either arm gives the same debate for the AI topic.
 */
export type DebateTaxonomy = TopicTaxonomy | LoadedTaxonomy;

export interface ConflictFile {
  claim_id: string;
  claim_label: string;
  description: string;
  status: string;
  linked_taxonomy_nodes: string[];
  instances: { doc_id: string; stance: string; assertion: string }[];
}

// ── Data root resolution ─────────────────────────────────

interface AiTriadConfig {
  data_root: string;
  taxonomy_dir: string;
  sources_dir?: string;
  conflicts_dir: string;
  debates_dir: string;
}

/**
 * Resolve the repo root for CLI/node contexts: walks up to `.aitriad.json` and THROWS
 * if not found.
 * ⚠ NOT for Electron apps — use `resolveRepoRootForApp` in `lib/electron-shared` (it adds
 * the `scripts/AITriad` marker + an `app.getAppPath()` packaged fallback). Don't cross the
 * wires. (t/1721)
 */
export function resolveRepoRoot(startDir: string): string {
  let dir = path.resolve(startDir);
  while (dir !== path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.aitriad.json'))) return dir;
    dir = path.dirname(dir);
  }
  throw new ActionableError({
    goal: 'Resolve data repository root',
    problem: 'Cannot find .aitriad.json in any parent directory',
    location: 'taxonomyLoader.resolveRepoRoot',
    nextSteps: [
      'Ensure you are running from within the ai-triad-research repository',
      `Verify that .aitriad.json exists in the repo root (searched upward from: ${startDir})`,
      'If the file is missing, restore it from git: git checkout -- .aitriad.json',
    ],
  });
}

export function resolveDataRoot(repoRoot: string): string {
  // Priority: env var > .aitriad.json
  if (process.env.AI_TRIAD_DATA_ROOT) {
    const envRoot = path.resolve(process.env.AI_TRIAD_DATA_ROOT);
    if (!fs.existsSync(envRoot)) {
      throw new ActionableError({
        goal: 'Resolve data repository root',
        problem: `AI_TRIAD_DATA_ROOT is set to '${envRoot}' but that directory does not exist`,
        location: 'taxonomyLoader.resolveDataRoot',
        nextSteps: [
          `Create the missing directory: mkdir -p "${envRoot}"`,
          'Fix the AI_TRIAD_DATA_ROOT environment variable to point to the correct data directory',
          'Unset AI_TRIAD_DATA_ROOT to fall back to .aitriad.json resolution',
        ],
      });
    }
    return envRoot;
  }
  const config = loadConfig(repoRoot);
  const dataRoot = path.resolve(repoRoot, config.data_root);
  if (!fs.existsSync(dataRoot)) {
    throw new ActionableError({
      goal: 'Resolve data repository root',
      problem: `Data root '${dataRoot}' (from .aitriad.json data_root: '${config.data_root}') does not exist`,
      location: 'taxonomyLoader.resolveDataRoot',
      nextSteps: [
        'Run Install-AITriadData to set up the data repository',
        `Set AI_TRIAD_DATA_ROOT to an existing data directory`,
        `Verify the data_root value in .aitriad.json points to a valid relative path (currently: '${config.data_root}')`,
      ],
    });
  }
  return dataRoot;
}

/**
 * Resolve the sources directory path. Returns null if it doesn't exist
 * (sources are optional — evidence retrieval gracefully degrades).
 */
export function resolveSourcesDir(repoRoot: string): string | null {
  const dataRoot = resolveDataRoot(repoRoot);
  const config = loadConfig(repoRoot);
  const sourcesDir = path.join(dataRoot, config.sources_dir ?? 'sources');
  return fs.existsSync(sourcesDir) ? sourcesDir : null;
}

/**
 * t/1450: Load the comp-linguist per-POV, per-BDI situation register-statements sidecar.
 * Node-only (reads the filesystem) — kept OUT of taxonomyContext.ts, which is
 * renderer-reachable and must stay browser-safe (no `fs`). Graceful-missing: a missing or
 * malformed file returns null, so the feature is silently off (AC1). Mirrors loadCoverageMap.
 */
export function loadSituationStatements(dataRoot: string): SituationStatements | null {
  const p = path.join(
    dataRoot,
    'research-artifacts',
    'comp-linguist',
    'situation-statements',
    'situation_statements.json',
  );
  const file = readablePath(p);
  if (file === null || !fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8').replace(/^﻿/, ''));
    if (raw && typeof raw === 'object') {
      // Drop the non-situation _provenance key; keep only situation entries.
      const out: SituationStatements = {};
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (key.startsWith('_')) continue;
        out[key] = value as SituationStatements[string];
      }
      return out;
    }
    return null;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-loader', level: 'warn', message: 'situation statements unreadable — returning null. err=' + String(err) });
    return null;
  }
}

function loadConfig(repoRoot: string): AiTriadConfig {
  const configPath = path.join(repoRoot, '.aitriad.json');
  if (!fs.existsSync(configPath)) {
    throw new ActionableError({
      goal: 'Load AI model configuration',
      problem: `Configuration file not found: ${configPath}`,
      location: 'taxonomyLoader.loadConfig',
      nextSteps: [
        'Ensure you are running from the ai-triad-research repo root',
        'Verify that .aitriad.json exists in the repository root',
        'If the file is missing, restore it from git: git checkout -- .aitriad.json',
      ],
    });
  }
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, ''));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'taxonomy-loader',
      level: 'error',
      message: `Failed to parse config file: ${configPath}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    const errMsg = err instanceof ActionableError ? err.problem : (err instanceof Error ? err.message : String(err));
    throw new ActionableError({
      goal: 'Parse AI model configuration',
      problem: `Failed to parse ${configPath}: ${errMsg}`,
      location: 'taxonomyLoader.loadConfig',
      nextSteps: [
        `Open ${configPath} and fix the JSON syntax (trailing commas, unquoted keys, etc.)`,
        'Run the file through a JSON linter: npx jsonlint .aitriad.json',
        'If the file is corrupted, restore it from git: git checkout -- .aitriad.json',
      ],
      innerError: err,
    });
  }
}

// ── Taxonomy loading ─────────────────────────────────────

/** The path to read a topic's file by, or null (with a WARN) when it leads out of the topic folder (t/3284). */
function readablePath(filePath: string): string | null {
  try {
    return topicSafePath(filePath);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-loader', level: 'warn', message: `Not reading ${filePath}: ${String(err)}` });
    process.stderr.write(`[taxonomy-loader] Warning: not reading ${filePath}: it leads out of the topic folder\n`);
    return null;
  }
}

function loadJsonSafe<T>(filePath: string, fallback: T): T {
  const file = readablePath(filePath);
  return parseJsonSafe(file !== null && fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null, filePath, fallback);
}

/** The shared parse step: null text = the file is absent (WARN, empty default); text that does not parse = a system.error WARN and the empty default. `label` names the file in the messages. */
function parseJsonSafe<T>(text: string | null, filePath: string, fallback: T): T {
  if (text === null) {
    process.stderr.write(`[taxonomy-loader] Warning: File not found: ${filePath} — using empty default\n`);
    return fallback;
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '')) as T;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'taxonomy-loader',
      level: 'warn',
      message: `Failed to parse ${filePath} — using empty default`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    process.stderr.write(`[taxonomy-loader] Warning: Failed to parse ${filePath}: ${err instanceof Error ? err.message : err} — using empty default\n`);
    return fallback;
  }
}

/**
 * The files of ONE taxonomy folder as the loading core reads them, by name relative to the folder (t/2224). The core is synchronous; where the files come from is not its
 * business: `fsTaxonomyFiles` reads the disk (CLIs, desktop), `readerTaxonomyFiles` serves what loadTaxonomyForReader fetched through a TaxonomyByteReader (hosted).
 */
interface TaxonomyFiles {
  /** The parsed JSON of a file, or `fallback` (with a WARN) when it is absent or does not parse. */
  json<T>(rel: string, fallback: T): T;
  has(rel: string): boolean;
  bytes(rel: string): Buffer;
}

function fsTaxonomyFiles(taxonomyDir: string): TaxonomyFiles {
  return {
    json: (rel, fallback) => loadJsonSafe(path.join(taxonomyDir, rel), fallback),
    has: (rel) => { const file = readablePath(path.join(taxonomyDir, rel)); return file !== null && fs.existsSync(file); },
    bytes: (rel) => fs.readFileSync(topicSafePath(path.join(taxonomyDir, rel))),
  };
}

function readerTaxonomyFiles(label: string, texts: Map<string, string | null>, bytes: Map<string, Buffer>): TaxonomyFiles {
  return {
    json: (rel, fallback) => parseJsonSafe(texts.get(rel) ?? null, `${label}/${rel}`, fallback),
    has: (rel) => (texts.get(rel) ?? null) !== null || bytes.has(rel),
    // Only ever called after has(rel) is true (the core skips a half-present pair), and has() is true for bytes only when they were read.
    bytes: (rel) => bytes.get(rel) as Buffer,
  };
}

/** Merge synthetic multi-vector embeddings into the base embedding map in-place. */
function loadSyntheticEmbeddings(files: TaxonomyFiles, embeddings: Record<string, NodeEmbedding>, prefixes: readonly string[]): void {
  for (const pov of prefixes) {
    const npyPath = `synthetic/embeddings_${pov}.npy`;
    const idxPath = `synthetic/index_${pov}.json`;
    if (!files.has(npyPath) || !files.has(idxPath)) continue;
    const parsed = parseNpy(files.bytes(npyPath));
    const index = files.json<Record<string, { start: number; count: number }>>(idxPath, {});
    const synVecs = extractNodeVectors(parsed, index, pov);
    for (const [nodeId, entry] of Object.entries(synVecs)) {
      if (!entry.vectors?.length) continue;
      if (embeddings[nodeId]) {
        embeddings[nodeId].vectors = entry.vectors;
      } else {
        embeddings[nodeId] = { pov: entry.pov, vector: entry.vectors[0], vectors: entry.vectors };
      }
    }
  }
}

/**
 * Load synthetic statement texts per node (t/4644) — non-pruned corpus_<pov>.json entries,
 * grouped by node_id in file order. This is the SAME grouping generate_corpus.py's
 * export-embeddings uses to build embeddings_<pov>.npy, so index i of a node's statement list
 * here corresponds to row i of embeddings[nodeId].vectors (set by loadSyntheticEmbeddings above).
 */
function loadSyntheticStatementTexts(files: TaxonomyFiles, prefixes: readonly string[]): Record<string, string[]> {
  const statements: Record<string, string[]> = {};
  for (const pov of prefixes) {
    const corpusPath = `synthetic/corpus_${pov}.json`;
    const corpus = files.json<{ entries?: { node_id: string; statement: string; pruned?: boolean }[] }>(
      corpusPath, {},
    );
    for (const entry of corpus.entries ?? []) {
      if (entry.pruned) continue;
      (statements[entry.node_id] ??= []).push(entry.statement);
    }
  }
  return statements;
}

/** Normalise the lineage mapping: support both old flat-string and new {l1, l2} value formats. */
function normalizeLineageMapping(
  raw: Record<string, string | { l1: string; l2: string }>,
): Record<string, { l1: string; l2: string }> {
  const out: Record<string, { l1: string; l2: string }> = {};
  for (const [name, val] of Object.entries(raw)) {
    out[name] = typeof val === 'string' ? { l1: val, l2: 'uncategorized' } : val;
  }
  return out;
}

/**
 * Load the taxonomy of ANY topic from its context (phase 2, t/2063). NOT topic-complete yet: the camp and situations FILE NAMES, the camp keys and the prefixes come from the
 * context, but the taxonomy FOLDER still comes from `config.taxonomy_dir` and the data root from the environment or the repo root (`resolveDataRoot`), and the edges, embeddings,
 * lineage and policy registry files are still read from that one global folder. So two topics in one process load only if they share a data root and a folder.
 * B5 (t/2203, t/2202) replaces this with a loader that takes only the TopicContext and reads `ctx.packRoot` and `ctx.taxonomyDir`; until then do not read this as a
 * per-topic root.
 */
export function loadTaxonomyIn(ctx: TopicContext, repoRoot: string): TopicTaxonomy {
  const dataRoot = resolveDataRoot(repoRoot);
  const config = loadConfig(repoRoot);
  return loadTaxonomyFromDirIn(ctx, path.join(dataRoot, config.taxonomy_dir));
}

/**
 * Load the taxonomy of a topic from its OWN context alone (phase 2 B5, t/2203; PA p/473#30, TL p/32#662): the root is `ctx.packRoot` and the folder is
 * `ctx.taxonomyDir` (or `opts.taxonomyDir`, the folder the app has switched to), both pack-relative. There is NO second root argument, so a caller cannot pass topic
 * A's context with topic B's root (the #7018 lesson). Reads no environment variable and no `.aitriad.json`. The folder goes through the pack-path check
 * (`assertPackDir`, then `ctx.resolve`), so a path outside the pack is refused. Reads with fs: lib/topic's reader is async and text-only, and this loader also
 * reads the binary synthetic embeddings (t/2204 adds a bytes read there).
 */
export function loadTaxonomyFor(ctx: TopicContext, opts: { taxonomyDir?: string } = {}): TopicTaxonomy {
  return loadTaxonomyFromDirIn(ctx, ctx.resolve(assertPackDir(opts.taxonomyDir ?? ctx.taxonomyDir)));
}

/** The taxonomy folder under a data root when the caller does not name one (the value `.aitriad.json` carries today). */
export const DEFAULT_TAXONOMY_SUBDIR = 'taxonomy/Origin';

/**
 * Load a taxonomy from a data root the CALLER names (t/2171, PI D-158: one site hosts several topics, so the root is per call).
 * Reads no environment variable and no `.aitriad.json`: the root is `dataRoot`, the taxonomy folder is `dataRoot/<taxonomySubdir>`.
 * Loading is the same as `loadTaxonomy`; a missing folder gives the same empty result its files do. The CLIs keep `loadTaxonomy`.
 */
export function loadTaxonomyAt(dataRoot: string, taxonomySubdir: string = DEFAULT_TAXONOMY_SUBDIR): LoadedTaxonomy {
  return legacyTaxonomy(loadTaxonomyFromDirIn(BUILTIN_AI_CONTEXT, path.join(path.resolve(dataRoot), taxonomySubdir)), BUILTIN_AI_CONTEXT);
}

/** The topic-generic loading body: every camp file, the situations file and the global files read from `taxonomyDir`. No env var, no config. */
function loadTaxonomyFromDirIn(ctx: TopicContext, taxonomyDir: string): TopicTaxonomy {
  return assembleTaxonomy(ctx, fsTaxonomyFiles(taxonomyDir));
}

/** The names (relative to the taxonomy folder) of every file the core can read for `ctx`: text files and the one binary kind (synthetic embeddings). */
function taxonomyFileNames(ctx: TopicContext): { text: string[]; bytes: { rel: string; needs: string }[] } {
  const prefixes = ctx.camps.map(c => c.prefix);
  const policy = ctx.manifest.modules.policyActions;
  return {
    text: [
      ...ctx.camps.map(c => c.taxonomyFile), ctx.manifest.situations.file, 'edges.json', 'embeddings.json', 'lineage_categories.json',
      ...(policy.enabled ? [policy.file] : []),
      ...prefixes.flatMap(p => [`synthetic/index_${p}.json`, `synthetic/corpus_${p}.json`]),
    ],
    // a synthetic .npy is used only with its index (the core skips a half-present pair), so it is read only when the index exists
    bytes: prefixes.map(p => ({ rel: `synthetic/embeddings_${p}.npy`, needs: `synthetic/index_${p}.json` })),
  };
}

/**
 * The same taxonomy as `loadTaxonomyFor`, with every file opened THROUGH A READER (t/2224, t/2204 criterion 2): the hosted server reads packs through the
 * GitHub API, and every file, text or bytes, then passes the reader's one containment check. The context's own folder (or `opts.taxonomyDir`) is checked with
 * `assertPackDir`; `opts.ref` goes to the reader. A file the reader says is absent is absent exactly as on disk (empty default and a WARN); a reader that throws
 * (containment, an unreachable store) throws out of here: nothing is swallowed. The files are fetched together, then assembled by the same synchronous core.
 */
export async function loadTaxonomyForReader(ctx: TopicContext, reader: TaxonomyByteReader, opts: { taxonomyDir?: string; ref?: string } = {}): Promise<TopicTaxonomy> {
  const dir = assertPackDir(opts.taxonomyDir ?? ctx.taxonomyDir);
  const readOpts = opts.ref === undefined ? undefined : { ref: opts.ref };
  const names = taxonomyFileNames(ctx);
  const texts = new Map<string, string | null>();
  const bytes = new Map<string, Buffer>();
  await Promise.all(names.text.map(async (rel) => { texts.set(rel, await reader.readText(`${dir}/${rel}`, readOpts)); }));
  // The binary files come second, and only where their index exists: a pack with no synthetic folder never asks the reader for bytes, so a reader without a bytes read still serves it.
  await Promise.all(names.bytes.filter(({ needs }) => texts.get(needs) != null).map(async ({ rel }) => {
    const b = await reader.readBytes(`${dir}/${rel}`, readOpts);
    if (b) bytes.set(rel, Buffer.from(b.buffer, b.byteOffset, b.byteLength));
  }));
  return assembleTaxonomy(ctx, readerTaxonomyFiles(dir, texts, bytes));
}

/** The topic-generic assembly: every file is read through `files` (names relative to the taxonomy folder). */
function assembleTaxonomy(ctx: TopicContext, files: TaxonomyFiles): TopicTaxonomy {

  // One file per camp of the topic, by the file NAME the manifest gives it, joined with THIS loader's own data root (never the context's resolved paths).
  const campFiles: Record<string, { nodes: PovNode[] }> = {};
  for (const camp of ctx.camps) campFiles[camp.key] = files.json<{ nodes: PovNode[] }>(camp.taxonomyFile, { nodes: [] });
  const campPrefixes = ctx.camps.map(c => c.prefix);
  const sit = files.json<{ nodes: SituationNode[] }>(ctx.manifest.situations.file, { nodes: [] });
  const allEdges = files.json<EdgesFile | null>('edges.json', null);

  // Embeddings: { model, dimension, node_count, nodes: { [id]: { pov, vector } } }
  const embeddingsRaw = files.json<{ nodes?: Record<string, { pov: string; vector: number[] }> }>(
    'embeddings.json',
    { nodes: {} },
  );
  const embeddings: Record<string, NodeEmbedding> = embeddingsRaw.nodes ?? {};

  // Synthetic multi-vector embeddings (optional — produced by Export-SyntheticEmbeddings)
  loadSyntheticEmbeddings(files, embeddings, campPrefixes);
  const syntheticStatements = loadSyntheticStatementTexts(files, campPrefixes);

  // Policy registry (t/2221): the file the manifest names (modules.policyActions.file) when the module is enabled; a topic without the module has no registry, and nothing is read.
  const policyModule = ctx.manifest.modules.policyActions;
  const policyRaw = policyModule.enabled
    ? files.json<{ policies?: PolicyRef[] }>(policyModule.file, { policies: [] })
    : { policies: [] };
  const policyRegistry: PolicyRef[] = (policyRaw.policies ?? []).map(p => ({
    id: p.id,
    action: p.action,
    source_povs: p.source_povs,
    status: p.status,
    merged_into: p.merged_into,
  }));

  // Lineage categories (optional — absent means lineage distribution unavailable)
  const lineageRaw = files.json<{
    mapping?: Record<string, string | { l1: string; l2: string }>;
    level2_categories?: { id: string; label: string; l1_parent: string; member_count: number }[];
  } | null>('lineage_categories.json', null);

  let lineageCategories: LineageCategoryData | undefined;
  if (lineageRaw?.mapping && lineageRaw?.level2_categories) {
    lineageCategories = {
      mapping: normalizeLineageMapping(lineageRaw.mapping),
      level2_categories: lineageRaw.level2_categories,
    };
  }

  // ── Supersession: chain resolution + cycle/dangling/cross-kind detection (t/4872: situations
  // join the same combined index as POV nodes, so a cited id of either kind resolves the same
  // way — resolveNode/isSuperseded/allNodesById all operate over the union). ──────────────
  const allPovNodes: PovNode[] = ctx.camps.flatMap(c => campFiles[c.key].nodes ?? []);
  const allSupersedableNodes: (PovNode | SituationNode)[] = [...allPovNodes, ...(sit.nodes ?? [])];

  const warnSupersession = (message: string): void => {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-loader', level: 'warn', message });
  };

  const { allNodesById, resolveNode, isSuperseded } = buildSupersessionIndex(allSupersedableNodes, warnSupersession);

  // Filter embeddings: drop superseded POV and situation nodes; keep all other node types (policy, cc).
  const selectableEmbeddings: Record<string, NodeEmbedding> = {};
  for (const [id, emb] of Object.entries(embeddings)) {
    if (!isSuperseded(id)) selectableEmbeddings[id] = emb;
  }

  // Build selectable edge set: drop any edge whose source or target is superseded.
  const edges: EdgesFile | null = allEdges
    ? { ...allEdges, edges: allEdges.edges.filter(e => !isSuperseded(e.source) && !isSuperseded(e.target)) }
    : null;

  const selectable = (key: string): { nodes: PovNode[] } => ({ nodes: (campFiles[key]?.nodes ?? []).filter(n => !n.superseded_by) });
  return {
    camps: Object.fromEntries(ctx.camps.map(c => [c.key, selectable(c.key)])),
    topicId: ctx.id,
    situations: { nodes: (sit.nodes ?? []).filter(n => !n.superseded_by) },
    edges,
    allEdges,
    embeddings: selectableEmbeddings,
    syntheticStatements,
    policyRegistry,
    lineageCategories,
    allNodesById,
    resolveNode,
  };
}

/**
 * The legacy LoadedTaxonomy of a TopicTaxonomy: the three named fields filled from `camps`, everything else the same objects. The ONE converter between the two shapes (PA ruling,
 * t/2063#5): it throws when the topic's camp keys are not exactly the three the legacy shape holds, so a legacy caller never receives a taxonomy with camps silently missing.
 */
export function legacyTaxonomy(taxonomy: TopicTaxonomy, ctx: TopicContext): LoadedTaxonomy {
  const keys = ctx.camps.map(c => c.key);
  if (keys.length !== LEGACY_CAMP_KEYS.length || !LEGACY_CAMP_KEYS.every(k => keys.includes(k))) {
    throw new ActionableError({
      goal: 'Convert a topic taxonomy to the legacy three-camp shape',
      problem: `topic ${ctx.id} has the camps [${keys.join(', ')}], but the legacy shape holds exactly [${LEGACY_CAMP_KEYS.join(', ')}]`,
      location: 'taxonomyLoader.legacyTaxonomy',
      nextSteps: ['Use the TopicTaxonomy from loadTaxonomyIn(ctx, repoRoot) and read its camps map', 'Only the built-in AI topic can use the deprecated loadTaxonomy(repoRoot)'],
    });
  }
  return {
    ...(Object.fromEntries(LEGACY_CAMP_KEYS.map(k => [k, taxonomy.camps[k]])) as Pick<LoadedTaxonomy, LegacyCampKey>),
    situations: taxonomy.situations,
    edges: taxonomy.edges,
    allEdges: taxonomy.allEdges,
    embeddings: taxonomy.embeddings,
    syntheticStatements: taxonomy.syntheticStatements,
    policyRegistry: taxonomy.policyRegistry,
    lineageCategories: taxonomy.lineageCategories,
    allNodesById: taxonomy.allNodesById,
    resolveNode: taxonomy.resolveNode,
  };
}

/** @deprecated [topic-wrapper] Loads the built-in AI topic; use loadTaxonomyIn(ctx, repoRoot). */
export function loadTaxonomy(repoRoot: string): LoadedTaxonomy {
  return legacyTaxonomy(loadTaxonomyIn(BUILTIN_AI_CONTEXT, repoRoot), BUILTIN_AI_CONTEXT);
}

/**
 * @deprecated [topic-wrapper] Loads the built-in AI topic in the topic shape, for the server's inquiry deps only (t/2764, PA ruling t/2764#18): the server may not
 * name the built-in context (t/1969#9 point A). Removed when the server's inquiry deps read the request topic's taxonomy through that topic's own backend
 * (t/2779). `loadTaxonomyIn(topic, root)` is not that: it reads another topic's files from the process's own data root.
 * Returns the context with the taxonomy (t/2778, PA ruling t/2778#11): the engine takes the pair, and the server still names no built-in context.
 */
export function loadTopicTaxonomy(repoRoot: string): { taxonomy: TopicTaxonomy; topic: TopicContext } {
  return { taxonomy: loadTaxonomyIn(BUILTIN_AI_CONTEXT, repoRoot), topic: BUILTIN_AI_CONTEXT };
}

// ── Conflict loading ─────────────────────────────────────

export function loadConflicts(repoRoot: string): ConflictFile[] {
  const dataRoot = resolveDataRoot(repoRoot);
  const config = loadConfig(repoRoot);
  return loadConflictsFile(path.join(dataRoot, config.conflicts_dir, 'conflicts.json'));
}

export function loadConflictsFile(conflictsPath: string): ConflictFile[] {
  const raw = loadJsonSafe<{ conflicts?: ConflictFile[] } | null>(conflictsPath, null);
  if (!raw || !Array.isArray(raw.conflicts)) return [];
  return raw.conflicts;
}

// ── Vocabulary loading ──────────────────────────────────

export function loadVocabulary(repoRoot: string): { standardized: unknown[]; colloquial: unknown[] } {
  const dataRoot = resolveDataRoot(repoRoot);
  return loadVocabularyDir(path.join(dataRoot, 'dictionary'));
}

export function loadVocabularyDir(dictDir: string): { standardized: unknown[]; colloquial: unknown[] } {
  const stdDir = path.join(dictDir, 'standardized');
  const colDir = path.join(dictDir, 'colloquial');

  const standardized: unknown[] = [];
  const colloquial: unknown[] = [];

  const stdReadable = readablePath(stdDir);
  // t/3180: a new topic has no dictionary yet; say so once instead of returning two empty lists in silence.
  if (!fs.existsSync(dictDir)) process.stderr.write(`[taxonomy-loader] Warning: No dictionary at ${dictDir} — using an empty one\n`);
  if (stdReadable !== null && fs.existsSync(stdReadable)) {
    for (const f of fs.readdirSync(stdReadable).filter(f => f.endsWith('.json'))) {
      const data = loadJsonSafe(path.join(stdDir, f), null);
      if (data) standardized.push(data);
    }
  }
  const colReadable = readablePath(colDir);
  if (colReadable !== null && fs.existsSync(colReadable)) {
    for (const f of fs.readdirSync(colReadable).filter(f => f.endsWith('.json'))) {
      const data = loadJsonSafe(path.join(colDir, f), null);
      if (data) colloquial.push(data);
    }
  }

  return { standardized, colloquial };
}

// ── Markdown conversion via markitdown ──────────────────

/**
 * Convert a file to Markdown using Microsoft's markitdown CLI.
 * Falls back to raw content if markitdown is not installed.
 */
export async function convertToMarkdown(filePath: string): Promise<string> {
  // t/3284: throws, rather than skipping, when the named document leads out of its topic folder.
  let resolved = topicSafePath(path.resolve(filePath));

  // openSync is the first file operation — no statSync precedes it,
  // eliminating the check-then-use race (js/file-system-race, t/2001#8 fd-pattern).
  let fd: number = -1;
  let isDir = false;
  try {
    fd = fs.openSync(resolved, 'r');
    isDir = fs.fstatSync(fd).isDirectory();
    if (isDir) fs.closeSync(fd);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new ActionableError({
        goal: 'Load debate source document',
        problem: `File not found: ${resolved}`,
        location: 'taxonomyLoader.convertToMarkdown',
        nextSteps: [
          `Verify the file path is correct: ${resolved}`,
          'Check that the file has not been moved or renamed',
          'If using a relative path, ensure you are running from the repository root',
        ],
      });
    }
    if (code !== 'EISDIR') throw err;
    isDir = true; // Windows: directory open throws EISDIR before fstatSync
  }

  // If path is a directory, look for snapshot.md or the first .md file inside
  if (isDir) {
    const snapshot = topicSafePath(path.join(resolved, 'snapshot.md'));
    try {
      fd = fs.openSync(snapshot, 'r');
      resolved = snapshot;
    } catch {
      const mdFiles = fs.readdirSync(resolved).filter(f => f.endsWith('.md'));
      if (mdFiles.length > 0) {
        resolved = topicSafePath(path.join(resolved, mdFiles[0]));
        fd = fs.openSync(resolved, 'r');
      } else {
        throw new ActionableError({
          goal: 'Load debate source document',
          problem: `Path is a directory with no .md files: ${resolved}`,
          location: 'taxonomyLoader.convertToMarkdown',
          nextSteps: [
            'Point docPath to a specific file, not a directory',
            `Add a snapshot.md file to ${resolved}`,
          ],
        });
      }
    }
  }

  if (resolved.endsWith('.md')) {
    try {
      return stripDataUris(repairSnapshotMojibake(fs.readFileSync(fd, 'utf-8')).text).text;
    } finally {
      fs.closeSync(fd);
    }
  }

  fs.closeSync(fd);
  try {
    return await runMarkitdown(resolved);
  } catch {
    process.stderr.write(`[taxonomy-loader] markitdown not available, reading raw content\n`);
    const fallbackFd = fs.openSync(resolved, 'r');
    try {
      return fs.readFileSync(fallbackFd, 'utf-8');
    } finally {
      fs.closeSync(fallbackFd);
    }
  }
}

/**
 * Convert HTML string to Markdown using markitdown via a temp file.
 */
export async function htmlToMarkdown(html: string): Promise<string> {
  const { tmpdir } = await import('os');
  const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'aitriad-'));
  const tmpFile = path.join(tmpDir, 'input.html');
  try {
    // codeql[js/http-to-file-access] intentional: network HTML written to an app-generated mkdtempSync path for markitdown conversion; path is not user-controlled
    fs.writeFileSync(tmpFile, html, 'utf-8');
    return await runMarkitdown(tmpFile);
  } catch {
    process.stderr.write(`[taxonomy-loader] markitdown not available, stripping HTML tags\n`);
    return stripHtmlFallback(html);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true }); } catch { /* ignore */ }
  }
}

async function runMarkitdown(filePath: string): Promise<string> {
  const { execFile } = await import('child_process');
  return new Promise((resolve, reject) => {
    execFile('markitdown', [filePath], { timeout: 30_000, maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout);
    });
  });
}

// Exported for testing only — not part of the public module API.
// Output is Markdown text consumed by callers; it is NOT HTML-rendered,
// so residual HTML entities in the output are inert (appear as literal text).
// Strips script/style/head blocks via a stability loop. Termination guaranteed:
// lazy matching always removes the shortest possible match, so s strictly shrinks
// toward a fixed point and the loop exits when no further tags can be matched.
export function stripHtmlFallback(html: string): string {
  let s = html;
  let prev: string;
  do {
    prev = s;
    // codeql[js/bad-tag-filter]
    // codeql[js/incomplete-multi-character-sanitization] do-while exits on stability; termination guaranteed by strict shrinking
    s = s
      .replace(/<script[\s\S]*?<\/script[^>]*>/gi, '')
      .replace(/<style[\s\S]*?<\/style[^>]*>/gi, '')
      .replace(/<noscript[\s\S]*?<\/noscript[^>]*>/gi, '')
      .replace(/<head[\s\S]*?<\/head[^>]*>/gi, '')
      .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } while (s !== prev);
  return s;
}

// ── Source content loading ───────────────────────────────

export async function loadSourceContent(filePath: string): Promise<string> {
  return convertToMarkdown(filePath);
}

export async function fetchUrlContent(url: string): Promise<string> {
  // L10 fix (t/2528): route through SSRF-guarded fetcher (DNS/private-IP check).
  const result = await fetchUrlForPrompt(url);
  if (!result.ok) {
    throw new ActionableError({
      goal: 'Fetch debate source URL',
      problem: `Failed to fetch ${url}: ${result.reason ?? 'unknown error'}`,
      location: 'taxonomyLoader.fetchUrlContent',
      nextSteps: [
        'Verify the URL is correct and publicly accessible (HTTPS only)',
        'Check your network connection and any proxy settings',
        `Open the URL in a browser to confirm it loads: ${url}`,
        'If the resource requires authentication, download it manually and use a local file path instead',
      ],
    });
  }
  return result.text ?? '';
}
