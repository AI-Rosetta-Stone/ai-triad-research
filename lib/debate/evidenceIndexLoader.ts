// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveRepoRoot, resolveDataRoot } from './taxonomyLoader.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { storedSourceFacts, usableTitle } from './docTitlesFromSourcesIndex.js';
import type { SourceEvidenceIndex, DocMetaMap } from './evidenceFromSummaries.js';
import { isBuiltinTopic } from './seatInfo.js';
import { packFile } from './runDataRoot.js';
import { listSourceFolders, readSourceFile } from './sourceFiles.js';
import type { TopicContext } from '../topic/browser.js';

/** Whose data to read (t/3138). Absent means the built-in AI topic. */
export interface RunSource { topic: Pick<TopicContext, 'id' | 'packRoot' | 'taxonomyDir'>; packOnStorage?: boolean }

/** Load source evidence index from configured taxonomy directory. Returns undefined if not found. */
export function loadSourceEvidenceIndex(sessionId?: string, run?: RunSource): SourceEvidenceIndex | undefined {
  try {
    if (run && !isBuiltinTopic(run.topic)) {
      const file = packFile(run.topic, run.packOnStorage, 'source evidence index', run.topic.taxonomyDir, 'source_evidence_index.json');
      return file === undefined ? undefined : JSON.parse(fs.readFileSync(file, 'utf-8'));
    }
    const __dir = path.dirname(fileURLToPath(import.meta.url));
    const root = resolveRepoRoot(__dir);
    const dataRoot = resolveDataRoot(root);

    // Read .aitriad.json for taxonomy_dir (same as assignWeights.ts, modulateEdgeWeights.ts)
    const aitriadPath = path.join(root, '.aitriad.json');
    const aitriadConfig = JSON.parse(
      fs.readFileSync(aitriadPath, 'utf-8').replace(/^\uFEFF/, ''),
    ) as { taxonomy_dir: string };
    const taxonomyDir = path.join(dataRoot, aitriadConfig.taxonomy_dir);

    const indexPath = path.join(taxonomyDir, 'source_evidence_index.json');
    if (fs.existsSync(indexPath)) {
      return JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    }

    // File not found: log WARN with actual path
    getGlobalRecorder()?.record({
      type: 'state.error',
      component: 'debate-engine',
      level: 'warn',
      debate_id: sessionId,
      message: `Source evidence index not found at ${indexPath}`,
    });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'state.error',
      component: 'debate-engine',
      level: 'warn',
      debate_id: sessionId,
      message: 'Source evidence index unavailable',
      error: {
        name: (err as Error).name ?? 'Error',
        message: String(err),
        stack: (err as Error).stack,
      },
    });
  }
  return undefined;
}

/** Load document metadata map from configured sources directory. Returns undefined if not found. */
export function loadDocTitles(sessionId?: string, run?: RunSource): DocMetaMap | undefined {
  try {
    if (run && !isBuiltinTopic(run.topic)) {
      const dir = packFile(run.topic, run.packOnStorage, 'sources folder', 'sources');
      return dir === undefined ? undefined : loadDocMetadataMap(dir);
    }
    const __dir = path.dirname(fileURLToPath(import.meta.url));
    const root = resolveRepoRoot(__dir);
    const sourcesRoot = resolveSourcesRoot(root);
    if (!sourcesRoot) {
      // t/492: without the sources root no document has a title, and every evidence citation falls
      // back to its document id. Say so instead of returning quietly.
      getGlobalRecorder()?.record({
        type: 'state.error', component: 'debate-engine', level: 'warn', debate_id: sessionId,
        message: `Document titles not loaded: no sources root for repo root ${root} (sources_root in .aitriad.json is missing or its directory does not exist). Evidence will be cited by document id (t/492)`,
      });
      return undefined;
    }
    return loadDocMetadataMap(sourcesRoot);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'state.error',
      component: 'debate-engine',
      level: 'warn',
      debate_id: sessionId,
      message: 'Doc titles loading failed',
      error: {
        name: (err as Error).name ?? 'Error',
        message: String(err),
        stack: (err as Error).stack,
      },
    });
    return undefined;
  }
}

function resolveSourcesRoot(root: string): string | null {
  const configPath = path.join(root, '.aitriad.json');
  if (!fs.existsSync(configPath)) return null;
  const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  const sourcesRoot = config.sources_root ? path.resolve(root, config.sources_root) : null;
  if (!sourcesRoot || !fs.existsSync(sourcesRoot)) return null;
  return sourcesRoot;
}

function loadDocMetadataMap(sourcesRoot: string): DocMetaMap | undefined {
  const metaMap: Record<string, { title: string; resolved_url?: string; provenance_label?: string }> = {};
  for (const folder of listSourceFolders(sourcesRoot)) { // t/3283: the safe path, so a link cannot lead elsewhere
    const metadata = readSourceFile(sourcesRoot, `${folder}/metadata.json`);
    if (metadata === undefined) continue;
    const docMeta = loadSingleDocMeta(metadata, folder);
    if (docMeta) metaMap[folder] = docMeta;
  }
  return Object.keys(metaMap).length > 0 ? metaMap : undefined;
}

function loadSingleDocMeta(metadata: string, docName: string): { title: string; resolved_url?: string; provenance_label?: string } | null {
  try {
    const meta = JSON.parse(metadata);
    // t/492: a title that is only an identifier counts as no title, the same rule the hosted mapping uses.
    const title = usableTitle(meta.title, docName);
    if (!title) return null;
    const docMeta: { title: string; resolved_url?: string; provenance_label?: string } = { title };
    if (meta.resolved_url) docMeta.resolved_url = meta.resolved_url;
    if (meta.provenance?.length > 0 && meta.provenance[0].id) docMeta.provenance_label = meta.provenance[0].id;
    if (!docMeta.resolved_url && meta.url) docMeta.resolved_url = meta.url;
    return { ...docMeta, ...storedSourceFacts(meta) };
  } catch (err) {
    // One corrupt metadata file must not block the others, so skip this doc and say so.
    getGlobalRecorder()?.record({
      type: 'state.error',
      component: 'debate-engine',
      level: 'warn',
      message: `Skipping unreadable doc metadata for ${docName}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return null;
  }
}
