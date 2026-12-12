// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The Electron side of the glossary link kinds (t/1622): binds the pure modules (glossarySave, linkTargetSearch)
// to the real data root, the active taxonomy dir, the debate files and the local query embedding. The IPC
// handlers in ipc/debateHandlers.ts are one-liners over these.

import crypto from 'crypto';
import path from 'path';

import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import type { TranscriptEntry } from '../../../lib/debate/types.js';
import { loadDebateSession } from './debateIO.js';
import { computeQueryEmbedding } from './embeddings.js';
import { readEntityEmbeddings } from './entityEmbeddingsIO.js';
import { getActiveTaxonomyDirPath, getDataRootPath, resolveDataPath } from './fileIO.js';
import { desktopLinkKindsEnabled } from './desktopLinkKinds.js';
import { linkCapabilities, loadGlossary, saveGlossary, type GlossarySaveDeps } from './glossarySave.js';
import { linkSources, type LinkDirs } from './linkRegistries.js';
import { runLinkTargetSearch } from './linkTargetSearch.js';
import type {
  GlossaryLinkCapabilities, LinkTargetSearchResult, LoadedDebateGlossary, SaveGlossaryRequestOptions, SavedDebateGlossary,
} from './debateGlossaryTypes.js';

function dirs(): LinkDirs {
  return { taxonomyDir: getActiveTaxonomyDirPath(), dictionaryDir: path.join(getDataRootPath(), 'dictionary') };
}

function warn(message: string, err?: unknown): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'glossaryLink', level: 'warn', message,
    error: { name: (err as Error | undefined)?.name ?? 'Fallback', message: err === undefined ? message : String(err) },
  });
}

function saveDeps(): GlossarySaveDeps {
  return { debatesDir: resolveDataPath('debates'), dirs: dirs(), dataRoot: getDataRootPath(), env: process.env, warn };
}

/** At startup: say so when the rollback switch GLOSSARY_LINK_KINDS=0 has turned term links off (t/1884). */
export function warnIfLinkKindsOff(env: Record<string, string | undefined> = process.env): void {
  if (!desktopLinkKindsEnabled(env)) warn('GLOSSARY_LINK_KINDS is off (rollback switch): glossary terms can link to entities only; organization, vocabulary and lineage links are not offered or saved');
}

export const glossaryLinkCapabilities = (): GlossaryLinkCapabilities => linkCapabilities(process.env);

export const loadGlossaryWithCards = (debateId: string): LoadedDebateGlossary => loadGlossary(debateId, saveDeps());

export async function saveGlossaryWithRegistry(
  debateId: string, glossary: unknown, baseVersion: string, opts: SaveGlossaryRequestOptions | undefined,
): Promise<SavedDebateGlossary> {
  const session = await loadDebateSession(debateId) as { transcript?: TranscriptEntry[] };
  return saveGlossary(debateId, session.transcript ?? [], glossary, baseVersion, opts, saveDeps());
}

export function searchLinkTargetsIpc(req: unknown): Promise<LinkTargetSearchResult> {
  return runLinkTargetSearch(req, {
    sources: linkSources(dirs()),
    embeddings: readEntityEmbeddings(),
    embedQuery: computeQueryEmbedding,
    nonEntityLinks: desktopLinkKindsEnabled(process.env),
    digest: (bytes) => crypto.createHash('sha256').update(bytes).digest('hex'),
  });
}
