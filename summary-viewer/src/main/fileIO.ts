// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'fs';
import path from 'path';

import { app } from 'electron';
import { ActionableError } from '../../../lib/debate/errors';
import { renameSyncWithRetry } from '../../../lib/debate/persistence';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { createDataRootResolver } from '../../../lib/electron-shared/dataRootResolver.js';
import { resolveRepoRootForApp } from '../../../lib/electron-shared/resolveRepoRootForApp.js';
import { assertSafeId } from '../../../lib/electron-shared/safeId.js';
import { BDI_CATEGORIES, type TopicContext } from '../../../lib/topic/index.js';

// Repo root via the shared electron resolver (walks to .aitriad.json/scripts/AITriad,
// falls back to the packaged app path). Was a local findProjectRoot with a weak ../../.. fallback (t/1721).
export const PROJECT_ROOT = resolveRepoRootForApp(__dirname, path.dirname(app.getAppPath()));
const IS_PACKAGED = app?.isPackaged ?? false;

// ── Platform-specific default data directory ──
function getPlatformDataDir(): string {
  if (process.platform === 'darwin') {
    return path.join(app.getPath('home'), 'Library', 'Application Support', 'AITriad', 'data');
  } else if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || app.getPath('userData'), '..', 'AITriad', 'data');
  } else {
    const xdgData = process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share');
    return path.join(xdgData, 'aitriad', 'data');
  }
}

// ── Data path resolution from .aitriad.json ──
interface AiTriadConfig {
  data_root: string;
  sources_root?: string;
  taxonomy_dir: string;
  sources_dir: string;
  summaries_dir: string;
  conflicts_dir: string;
}

function loadDataConfig(): AiTriadConfig {
  const defaults: AiTriadConfig = {
    data_root: IS_PACKAGED ? getPlatformDataDir() : '.',
    taxonomy_dir: 'taxonomy/Origin',
    sources_dir: 'sources',
    summaries_dir: 'summaries',
    conflicts_dir: 'conflicts',
  };

  const searchPaths = [
    path.join(PROJECT_ROOT, '.aitriad.json'),
  ];
  if (IS_PACKAGED) {
    searchPaths.push(path.join(process.resourcesPath, '.aitriad.json'));
  }

  for (const configPath of searchPaths) {
    try {
      if (fs.existsSync(configPath)) {
        const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, ''));
        console.log(`[fileIO] Loaded config from ${configPath}`);
        return { ...defaults, ...raw };
      }
    } catch { /* telemetry — silent by design */ /* try next */ }
  }

  console.log(`[fileIO] Using default config (packaged=${IS_PACKAGED}, data_root=${defaults.data_root})`);
  return defaults;
}

// t/2198: the data root comes from the shared desktop resolver (lib/electron-shared/dataRootResolver.ts), the same rule as taxonomy-editor:
// AI_TRIAD_DATA_ROOT wins; else .aitriad.json's data_root (absolute, or relative to PROJECT_ROOT); from a git worktree whose configured root has
// no taxonomy/, the main checkout's data root, with a WARN naming both paths. The config is read on every call, as before.
const dataRootResolver = createDataRootResolver(() => ({
  env: process.env.AI_TRIAD_DATA_ROOT,
  configDataRoot: loadDataConfig().data_root,
  projectRoot: PROJECT_ROOT,
  isPackaged: IS_PACKAGED,
}));

export function resolveDataPath(subPath: string): string {
  const dataRoot = dataRootResolver().dataRoot;
  return path.isAbsolute(subPath) ? subPath : path.resolve(dataRoot, subPath);
}

/** Parse JSON with diagnostic error messages that identify the problem and suggest a fix. */
function parseJsonFile(filePath: string): unknown {
  const raw = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
  try {
    return JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const basename = path.basename(filePath);
    let diagnosis: string;
    if (raw.length === 0) {
      diagnosis = `${basename} is empty (0 bytes). It may have been truncated during a failed write.`;
    } else if (fs.existsSync(filePath + '.tmp')) {
      diagnosis = `${basename} appears corrupted and a .tmp file exists, indicating a write was interrupted. ` +
        `Try: rename ${basename}.tmp to ${basename} to recover the last successful write.`;
    } else if (!raw.trimStart().startsWith('{') && !raw.trimStart().startsWith('[')) {
      diagnosis = `${basename} does not start with {{ or [ — it may not be JSON. First 100 chars: "${raw.slice(0, 100)}"`;
    } else {
      diagnosis = `${basename} contains malformed JSON. It may have been hand-edited incorrectly or truncated. Parse error: ${msg}`;
    }
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'fileIO',
      level: 'error',
      message: `JSON parse error in ${path.basename(filePath)}: ${msg}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    throw new ActionableError({
      goal: `Parse JSON file ${path.basename(filePath)}`,
      problem: diagnosis,
      location: 'fileIO.ts:parseJsonFile',
      nextSteps: [
        `Verify the file exists and is valid JSON: ${filePath}`,
        'If a .tmp file exists alongside it, rename .tmp to the original to recover the last good write',
        'Open the file in an editor to inspect and fix malformed JSON',
      ],
    });
  }
}

/** Write JSON atomically: write to .tmp then rename. */
function writeJsonFileAtomic(filePath: string, data: unknown): void {
  const content = JSON.stringify(data, null, 2) + '\n';
  const tmpPath = filePath + '.tmp';
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    renameSyncWithRetry(tmpPath, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* telemetry — silent by design */ /* ignore */ }
    const msg = err instanceof Error ? err.message : String(err);
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'fileIO',
      level: 'error',
      message: `Failed to write JSON file ${path.basename(filePath)}: ${msg}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    throw new ActionableError({
      goal: `Write JSON file ${path.basename(filePath)}`,
      problem: `Failed to write: ${msg}`,
      location: 'fileIO.ts:writeJsonFileAtomic',
      nextSteps: [
        `Verify the directory is writable: ${path.dirname(filePath)}`,
        'Check available disk space',
        `Ensure the file is not locked by another process: ${filePath}`,
      ],
    });
  }
}

const _config = loadDataConfig();

function resolveSourcesDir(): string {
  // Priority: env var > sources_root in .aitriad.json > data_root/sources_dir
  // Note: sources_root points directly to the directory containing source folders
  // (not a parent that contains a sources/ subdirectory)
  const envRoot = process.env.AI_TRIAD_SOURCES_ROOT;
  if (envRoot) {
    return path.isAbsolute(envRoot) ? envRoot : path.resolve(PROJECT_ROOT, envRoot);
  }
  if (_config.sources_root) {
    return path.isAbsolute(_config.sources_root) ? _config.sources_root : path.resolve(PROJECT_ROOT, _config.sources_root);
  }
  return resolveDataPath(_config.sources_dir);
}

const SOURCES_DIR = resolveSourcesDir();
console.log(`[fileIO] SOURCES_DIR resolved to: ${SOURCES_DIR} (exists: ${fs.existsSync(SOURCES_DIR)})`);
console.log(`[fileIO] sources_root config: ${_config.sources_root ?? 'undefined'}, sources_dir config: ${_config.sources_dir}`);
const SUMMARIES_DIR = resolveDataPath(_config.summaries_dir);
const TAXONOMY_BASE = path.dirname(resolveDataPath(_config.taxonomy_dir));
let activeTaxonomyDir = resolveDataPath(_config.taxonomy_dir);

export interface DiscoveredSource {
  id: string;
  title: string;
  sourceType: string;
  url: string | null;
  authors: string[];
  dateIngested: string;
  importTime: string;
  sourceTime: string;
  povTags: string[];
  topicTags: string[];
  oneLiner: string;
  hasSummary: boolean;
}

export interface PipelineSummary {
  doc_id: string;
  taxonomy_version: string;
  generated_at: string;
  ai_model: string;
  temperature: number;
  pov_summaries: Record<string, {
    stance?: string;
    key_points: Array<{
      taxonomy_node_id: string | null;
      category: string;
      point: string;
      verbatim?: string;
      excerpt_context: string;
      stance?: string;
    }>;
  }>;
  factual_claims: Array<{
    claim: string;
    doc_position: string;
    potential_conflict_id: string | null;
  }>;
  unmapped_concepts: Array<{
    concept: string;
    suggested_label?: string;
    suggested_description?: string;
    suggested_pov: string;
    suggested_category: string;
    reason: string;
    resolved_node_id?: string;
    'Accelerationist Interpretation'?: string;
    'Safetyist Interpretation'?: string;
    'Skeptic Interpretation'?: string;
  }>;
}

/** The three dates of one source's metadata.json, each with its fallback (t/2200). */
function discoveredDates(meta: any): { dateIngested: string; importTime: string; sourceTime: string } {
  return {
    dateIngested: meta.date_ingested || '',
    importTime: meta.import_time || meta.date_ingested || '',
    sourceTime: meta.source_time || meta.date_published || '',
  };
}

/** One source's metadata.json as discoverSources lists it, each missing field filled with its default (t/2200). */
function toDiscoveredSource(meta: any, dirName: string, hasSummary: boolean): DiscoveredSource {
  const { dateIngested, importTime, sourceTime } = discoveredDates(meta);
  return {
    id: meta.id || dirName,
    title: meta.title || dirName,
    sourceType: meta.source_type || 'unknown',
    url: meta.url || null,
    authors: meta.authors || [],
    dateIngested,
    importTime,
    sourceTime,
    povTags: meta.pov_tags || [],
    topicTags: meta.topic_tags || [],
    oneLiner: meta.one_liner || '',
    hasSummary,
  };
}

export function discoverSources(): DiscoveredSource[] {
  const results: DiscoveredSource[] = [];

  if (!fs.existsSync(SOURCES_DIR)) return results;

  const dirs = fs.readdirSync(SOURCES_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory());

  for (const dir of dirs) {
    const metaPath = path.join(SOURCES_DIR, dir.name, 'metadata.json');
    if (!fs.existsSync(metaPath)) continue;

    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8').replace(/^\uFEFF/, ''));

      // Check if summary exists — only include sources with summaries
      const summaryPath = path.join(SUMMARIES_DIR, `${dir.name}.json`);
      const hasSummary = fs.existsSync(summaryPath);
      if (!hasSummary) continue;

      results.push(toDiscoveredSource(meta, dir.name, hasSummary));
    } catch {
      /* telemetry — silent by design */
      // Skip sources with invalid metadata
    }
  }

  return results;
}

export function loadSummary(docId: string): PipelineSummary | null {
  assertSafeId(docId, 'docId');
  const summaryPath = path.join(SUMMARIES_DIR, `${docId}.json`);
  if (!fs.existsSync(summaryPath)) return null;
  return parseJsonFile(summaryPath) as PipelineSummary;
}

export interface GraphAttributes {
  epistemic_type?: string;
  rhetorical_strategy?: string;
  assumes?: string[];
  falsifiability?: string;
  audience?: string;
  emotional_register?: string;
  intellectual_lineage?: string[];
  steelman_vulnerability?: string;
}

export interface TaxonomyNode {
  id: string;
  category: string;
  label: string;
  description: string;
  graph_attributes?: GraphAttributes;
}

export function getTaxonomyDirs(): string[] {
  if (!fs.existsSync(TAXONOMY_BASE)) return [];
  return fs.readdirSync(TAXONOMY_BASE, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name !== 'schemas')
    .map(d => d.name);
}

export function getActiveTaxonomyDirName(): string {
  return path.basename(activeTaxonomyDir);
}

export function setActiveTaxonomyDir(dirName: string): void {
  assertSafeId(dirName, 'dirName');
  const newDir = path.join(TAXONOMY_BASE, dirName);
  if (!fs.existsSync(newDir)) {
    throw new ActionableError({
      goal: `Switch to taxonomy directory "${dirName}"`,
      problem: `Taxonomy directory not found: ${dirName}`,
      location: 'fileIO.ts:setActiveTaxonomyDir',
      nextSteps: [
        `Verify the directory exists at: ${newDir}`,
        'Run getTaxonomyDirs() to list available taxonomy directories',
        'Check that the data root is configured correctly in .aitriad.json or $env:AI_TRIAD_DATA_ROOT',
      ],
    });
  }
  activeTaxonomyDir = newDir;
}

export function loadTaxonomy(): Record<string, TaxonomyNode> {
  const result: Record<string, TaxonomyNode> = {};

  if (!fs.existsSync(activeTaxonomyDir)) return result;

  const files = fs.readdirSync(activeTaxonomyDir)
    .filter(f => f.endsWith('.json') && !['embeddings.json', 'edges.json', 'policy_actions.json', 'Temp.json'].includes(f));

  for (const file of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(activeTaxonomyDir, file), 'utf-8').replace(/^\uFEFF/, ''));
      if (!Array.isArray(raw.nodes)) continue;
      for (const node of raw.nodes) {
        if (node.id) {
          result[node.id] = {
            id: node.id,
            category: node.category || '',
            label: node.label || '',
            description: node.description || '',
            graph_attributes: node.graph_attributes || undefined,
          };
        }
      }
    } catch {
      /* telemetry — silent by design */
      // Skip invalid taxonomy files
    }
  }

  return result;
}

export function readPolicyRegistry(): unknown {
  const filePath = path.join(activeTaxonomyDir, 'policy_actions.json');
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, ''));
  } catch {
    /* telemetry \u2014 silent by design */
    return null;
  }
}

// ── The camp list, file names and id shapes, read from a topic context (t/1972, platform separation phase 2) ──
// Each takes the context as a REQUIRED argument (t/1944#13 A1).

/** The situations layer's own pov key: platform-owned (RESERVED_CAMP_KEYS in lib/topic), not a camp. */
const SITUATIONS_POV = 'situations';

const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The taxonomy file NAME of a pov key (a camp's own file, or the situations file); undefined for an unknown pov. */
export function taxonomyFileForPov(topic: TopicContext, pov: string): string | undefined {
  if (pov === SITUATIONS_POV) return topic.manifest.situations.file;
  return topic.campByKey(pov)?.taxonomyFile;
}

/** The id prefix of a pov key ('acc', 'sit', ...); undefined for an unknown pov. */
export function idPrefixForPov(topic: TopicContext, pov: string): string | undefined {
  if (pov === SITUATIONS_POV) return topic.manifest.situations.prefix;
  return topic.campByKey(pov)?.prefix;
}

/** The id stem of a BDI category as the UI names it ('Beliefs' gives 'beliefs'); undefined for any other text. BDI is the platform's theory, not the topic's. */
export function categoryIdStem(category: string): string | undefined {
  return BDI_CATEGORIES.find((c) => capitalise(c) === category);
}

/** The taxonomy file name of the node an id belongs to, by its prefix; null when the prefix is no camp's and not the situations'. */
export function taxonomyFileForNodeId(topic: TopicContext, nodeId: string): string | null {
  for (const camp of topic.camps) {
    if (nodeId.startsWith(camp.nodePrefix)) return camp.taxonomyFile;
  }
  if (nodeId.startsWith(`${topic.manifest.situations.prefix}-`)) return topic.manifest.situations.file;
  return null;
}

/** The shape a generated node id is checked against, as the refusal message words it ('{acc|saf|skp}-{desires|beliefs|intentions}-NNN or sit-NNN'). */
function nodeIdShapeText(topic: TopicContext): string {
  const prefixes = topic.camps.map((c) => c.prefix).join('|');
  return `{${prefixes}}-{${BDI_CATEGORIES.join('|')}}-NNN or ${topic.manifest.situations.prefix}-NNN`;
}

export interface AddTaxonomyNodeRequest {
  pov: string;
  category: string;
  label: string;
  description: string;
  /** Per-camp values keyed by the topic's own camp keys (t/2762). */
  interpretations?: Record<string, string>;
  /** If provided, marks the unmapped concept as resolved in the summary JSON */
  docId?: string;
  conceptIndex?: number;
}

export interface AddTaxonomyNodeResult {
  success: boolean;
  nodeId: string;
  error?: string;
}

interface AddNodeTarget {
  filePath: string;
  isCrossCutting: boolean;
  povPrefix: string | undefined;
}

/** addTaxonomyNode's checks before it reads the file: a refusal, or the file to add to and how to number the node (t/2200). */
function addNodeTarget(topic: TopicContext, req: AddTaxonomyNodeRequest): AddTaxonomyNodeResult | AddNodeTarget {
  const fileName = taxonomyFileForPov(topic, req.pov);
  if (!fileName) {
    return { success: false, nodeId: '', error: `Unknown POV: ${req.pov}` };
  }

  const filePath = path.join(activeTaxonomyDir, fileName);
  if (!fs.existsSync(filePath)) {
    return { success: false, nodeId: '', error: `Taxonomy file not found: ${fileName}` };
  }

  const isCrossCutting = req.pov === SITUATIONS_POV;
  const povPrefix = idPrefixForPov(topic, req.pov);

  if (!isCrossCutting) {
    const catPrefix = categoryIdStem(req.category);
    if (!catPrefix) {
      return { success: false, nodeId: '', error: `Unknown category: ${req.category}` };
    }
  }
  return { filePath, isCrossCutting, povPrefix };
}

/** The next situation id: one past the highest `<prefix>-NNN` in the file, padded to 3 digits (t/2200). */
function nextSituationId(nodes: Array<{ id?: unknown }>, povPrefix: string | undefined): string {
  const prefix = `${povPrefix}-`;
  let maxNum = 0;
  for (const node of nodes) {
    if (typeof node.id === 'string' && node.id.startsWith(prefix)) {
      const numStr = node.id.slice(prefix.length);
      const num = parseInt(numStr, 10);
      if (!isNaN(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }
  return `${prefix}${String(maxNum + 1).padStart(3, '0')}`;
}

/** The next camp id: one past the highest `<pov>-<category>-NNN` in the file, padded to 3 digits (t/2200). */
function nextCampNodeId(nodes: Array<{ id?: unknown }>, povPrefix: string | undefined, catPrefix: string | undefined): string {
  const prefix = `${povPrefix}-${catPrefix}-`;
  let maxNum = 0;
  for (const node of nodes) {
    if (typeof node.id === 'string' && node.id.startsWith(prefix)) {
      const numStr = node.id.slice(prefix.length);
      const num = parseInt(numStr, 10);
      if (!isNaN(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }
  return `${prefix}${String(maxNum + 1).padStart(3, '0')}`;
}

/** The refusal addTaxonomyNode gives for a generated id the schema rejects (t/2200). */
function nonConformingIdError(topic: TopicContext, req: AddTaxonomyNodeRequest, newId: string, isCrossCutting: boolean): string {
  return `Generated node ID "${newId}" does not conform to the taxonomy schema (expected ${nodeIdShapeText(topic)}). Legacy cc- IDs were migrated to sit- (see taxonomy/Origin/cc-to-sit-mapping.json). Refusing to write. ${isCrossCutting ? `Check pov="${req.pov}" (category is ignored for situation nodes — check the topic context's camp prefixes).` : `Check pov="${req.pov}" and category="${req.category}".`}`;
}

/** The node addTaxonomyNode writes: the situation shape or the camp shape (t/2200). */
function newTaxonomyNode(topic: TopicContext, req: AddTaxonomyNodeRequest, newId: string, isCrossCutting: boolean): Record<string, unknown> {
  return isCrossCutting
    ? {
        id: newId,
        label: req.label,
        description: req.description,
        interpretations: req.interpretations || Object.fromEntries(topic.campKeys.map((key) => [key, ''])),
        linked_nodes: [],
        conflict_ids: [],
      }
    : {
        id: newId,
        category: req.category,
        label: req.label,
        description: req.description,
        parent_id: null,
        children: [],
        situation_refs: [],
      };
}

/** After addTaxonomyNode has written the node, records it on the summary's unmapped concept, when the request names one (t/2200). */
function markConceptResolved(req: AddTaxonomyNodeRequest, newId: string): void {
  if (req.docId != null && req.conceptIndex != null) {
    try {
      const summaryPath = path.join(SUMMARIES_DIR, `${req.docId}.json`);
      if (fs.existsSync(summaryPath)) {
        const summary = parseJsonFile(summaryPath) as Record<string, unknown>;
        const concepts = summary.unmapped_concepts as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(concepts) && concepts[req.conceptIndex]) {
          concepts[req.conceptIndex].resolved_node_id = newId;
          writeJsonFileAtomic(summaryPath, summary);
        }
      }
    } catch {
      /* telemetry — silent by design */
      // Non-fatal — taxonomy node was created successfully even if summary update fails
    }
  }
}

export function addTaxonomyNode(topic: TopicContext, req: AddTaxonomyNodeRequest): AddTaxonomyNodeResult {
  if (req.docId != null) assertSafeId(req.docId, 'docId');
  const target = addNodeTarget(topic, req);
  if (!(target as AddNodeTarget).filePath) return target as AddTaxonomyNodeResult;
  const { filePath, isCrossCutting, povPrefix } = target as AddNodeTarget;

  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(raw.nodes)) {
      return { success: false, nodeId: '', error: 'Taxonomy file has no nodes array' };
    }

    // Check for duplicate labels — if an existing node has the same label, return it instead of creating a new one
    const normalizedLabel = req.label.trim().toLowerCase();
    const existing = raw.nodes.find((n: { label?: string }) =>
      typeof n.label === 'string' && n.label.trim().toLowerCase() === normalizedLabel
    );
    if (existing) {
      console.log(`[addTaxonomyNode] Duplicate label detected: "${req.label}" matches existing node ${existing.id} — returning existing node`);
      return { success: true, nodeId: existing.id };
    }

    let newId: string;

    if (isCrossCutting) {
      // Situation IDs: sit-NNN (cc→sit migration applied)
      newId = nextSituationId(raw.nodes, povPrefix);
    } else {
      // POV IDs: pov-category-NNN
      const catPrefix = categoryIdStem(req.category);
      newId = nextCampNodeId(raw.nodes, povPrefix, catPrefix);
    }

    if (!topic.isNodeId(newId)) {
      return {
        success: false,
        nodeId: '',
        error: nonConformingIdError(topic, req, newId, isCrossCutting),
      };
    }

    const newNode = newTaxonomyNode(topic, req, newId, isCrossCutting);

    raw.nodes.push(newNode);
    raw.last_modified = new Date().toISOString().split('T')[0];

    writeJsonFileAtomic(filePath, raw);

    // Mark the unmapped concept as resolved in the summary JSON
    markConceptResolved(req, newId);

    return { success: true, nodeId: newId };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'fileIO',
      level: 'error',
      message: 'addTaxonomyNode failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    return { success: false, nodeId: '', error: String(err) };
  }
}

// ── Enrichment pipeline helpers ──────────────────────────────────────────────

/**
 * Patch fields on an existing taxonomy node. If parent_id is being set,
 * also updates the parent's children array.
 */
const ALLOWED_NODE_FIELDS = new Set(['source_refs', 'parent_id', 'parent_relationship', 'parent_rationale', 'graph_attributes']);

/** updateNodeFields' merge of the (already allowed) fields onto the node (t/2200). */
function mergeNodeFields(node: Record<string, unknown>, fields: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(fields)) {
    // For source_refs, append rather than replace
    if (key === 'source_refs' && Array.isArray(value)) {
      const existing = Array.isArray(node.source_refs) ? node.source_refs as string[] : [];
      const merged = [...new Set([...existing, ...value as string[]])];
      node.source_refs = merged;
    } else {
      node[key] = value;
    }
  }
}

/** Adds `nodeId` to the parent's children unless it is there already (t/2200). */
function addChildOnce(parent: Record<string, unknown>, nodeId: string): void {
  const children = Array.isArray(parent.children) ? parent.children as string[] : [];
  if (!children.includes(nodeId)) {
    children.push(nodeId);
    parent.children = children;
  }
}

/** updateNodeFields' parent bookkeeping, when fields set parent_id: the parent, in this file or another camp's, lists the node as a child (t/2200). */
function linkChildToParent(topic: TopicContext, nodes: Record<string, unknown>[], fileName: string, nodeId: string, fields: Record<string, unknown>): void {
  if (!('parent_id' in fields && fields.parent_id)) return;
  const parentId = fields.parent_id as string;
  const parentFileName = taxonomyFileForNodeId(topic, parentId);

  if (parentFileName === fileName) {
    // Same file — update in place
    const parent = nodes.find((n) => n.id === parentId);
    if (parent) {
      addChildOnce(parent, nodeId);
    }
  } else if (parentFileName) {
    // Different file (cross-POV parent) — update separately
    const parentPath = path.join(activeTaxonomyDir, parentFileName);
    if (fs.existsSync(parentPath)) {
      const parentRaw = parseJsonFile(parentPath) as { nodes: Record<string, unknown>[]; last_modified?: string };
      const parent = parentRaw.nodes?.find((n) => n.id === parentId);
      if (parent) {
        addChildOnce(parent, nodeId);
        parentRaw.last_modified = new Date().toISOString().split('T')[0];
        writeJsonFileAtomic(parentPath, parentRaw);
      }
    }
  }
}

/** The first field updateNodeFields may not set, or undefined when all are allowed (t/2200). */
function firstDisallowedField(fields: Record<string, unknown>): string | undefined {
  for (const key of Object.keys(fields)) {
    if (!ALLOWED_NODE_FIELDS.has(key)) {
      return key;
    }
  }
  return undefined;
}

export function updateNodeFields(topic: TopicContext, nodeId: string, fields: Record<string, unknown>): { success: boolean; error?: string } {
  const key = firstDisallowedField(fields);
  if (key !== undefined) {
    return { success: false, error: `Field "${key}" is not in the allowed update set` };
  }
  const fileName = taxonomyFileForNodeId(topic, nodeId);
  if (!fileName) return { success: false, error: `Cannot determine POV file for ${nodeId}` };

  const filePath = path.join(activeTaxonomyDir, fileName);
  if (!fs.existsSync(filePath)) return { success: false, error: `File not found: ${fileName}` };

  try {
    const raw = parseJsonFile(filePath) as { nodes: Record<string, unknown>[]; last_modified?: string };
    if (!Array.isArray(raw.nodes)) return { success: false, error: 'No nodes array in taxonomy file' };

    const node = raw.nodes.find((n) => n.id === nodeId);
    if (!node) return { success: false, error: `Node ${nodeId} not found in ${fileName}` };

    // Merge fields onto the node (keys pre-validated against ALLOWED_NODE_FIELDS above)
    mergeNodeFields(node, fields);

    // If parent_id was set, update the parent's children array
    linkChildToParent(topic, raw.nodes, fileName, nodeId, fields);

    raw.last_modified = new Date().toISOString().split('T')[0];
    writeJsonFileAtomic(filePath, raw);
    return { success: true };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'fileIO',
      level: 'error',
      message: 'updateNodeFields failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    return { success: false, error: String(err) };
  }
}

/**
 * Append proposed edges to edges.json, deduplicating by source|type|target.
 */
export function persistEdges(
  edges: Array<{
    source: string; target: string; type: string;
    bidirectional: boolean; confidence: number; rationale: string;
    model: string; strength?: string;
  }>,
): { success: boolean; count: number; error?: string } {
  const edgesPath = path.join(activeTaxonomyDir, 'edges.json');

  try {
    let edgesFile: { edges: unknown[]; last_modified?: string; discovery_log?: unknown[]; edge_types?: unknown[] };
    if (fs.existsSync(edgesPath)) {
      edgesFile = parseJsonFile(edgesPath) as typeof edgesFile;
    } else {
      edgesFile = { edges: [], last_modified: '', discovery_log: [], edge_types: [] };
    }

    if (!Array.isArray(edgesFile.edges)) edgesFile.edges = [];

    // Build existing edge keys for dedup
    const existingKeys = new Set(
      (edgesFile.edges as Array<{ source?: string; target?: string; type?: string }>)
        .map((e) => `${e.source}|${e.type}|${e.target}`),
    );

    const now = new Date().toISOString();
    let added = 0;

    for (const edge of edges) {
      const key = `${edge.source}|${edge.type}|${edge.target}`;
      if (existingKeys.has(key)) continue;

      edgesFile.edges.push({
        source: edge.source,
        target: edge.target,
        type: edge.type,
        bidirectional: edge.bidirectional,
        confidence: edge.confidence,
        rationale: edge.rationale,
        status: 'proposed',
        discovered_at: now,
        model: edge.model,
        ...(edge.strength ? { strength: edge.strength } : {}),
      });

      existingKeys.add(key);
      // Add reverse key for bidirectional edges
      if (edge.bidirectional) {
        existingKeys.add(`${edge.target}|${edge.type}|${edge.source}`);
      }
      added++;
    }

    edgesFile.last_modified = now;
    writeJsonFileAtomic(edgesPath, edgesFile);
    return { success: true, count: added };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'fileIO',
      level: 'error',
      message: 'persistEdges failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    return { success: false, count: 0, error: String(err) };
  }
}

/**
 * Return full node objects for a POV (optionally filtered by category).
 * Unlike loadTaxonomy(), includes parent_id, children, graph_attributes, etc.
 */
export function getNodesByPovCategory(topic: TopicContext, pov: string, category?: string): unknown[] {
  const fileName = taxonomyFileForPov(topic, pov);
  if (!fileName) return [];

  const filePath = path.join(activeTaxonomyDir, fileName);
  if (!fs.existsSync(filePath)) return [];

  try {
    const raw = parseJsonFile(filePath) as { nodes: Record<string, unknown>[] };
    if (!Array.isArray(raw.nodes)) return [];

    let nodes = raw.nodes;
    if (category) {
      nodes = nodes.filter((n) => n.category === category);
    }
    return nodes;
  } catch {
    /* telemetry — silent by design */
    return [];
  }
}

export function readSnapshot(sourceId: string): string {
  assertSafeId(sourceId, 'sourceId');
  const filePath = path.join(SOURCES_DIR, sourceId, 'snapshot.md');
  if (!fs.existsSync(filePath)) {
    return '';
  }
  return fs.readFileSync(filePath, 'utf-8');
}

// === Raw PDF resolution ===
// The renderer is sandboxed (no fs), so the raw PDF is read here and shipped
// over IPC as bytes. Sources store the original document under <id>/raw/*.pdf.

export function findRawPdfPath(sourceId: string): string | null {
  assertSafeId(sourceId, 'sourceId');
  const rawDir = path.join(SOURCES_DIR, sourceId, 'raw');
  if (!fs.existsSync(rawDir)) return null;
  const files = fs.readdirSync(rawDir);
  const pdf = files.find(f => f.toLowerCase().endsWith('.pdf'));
  if (!pdf) return null;
  return path.join(rawDir, pdf);
}

export function readRawPdfBytes(sourceId: string): Buffer | null {
  const pdfPath = findRawPdfPath(sourceId);
  if (!pdfPath) return null;
  return fs.readFileSync(pdfPath);
}
