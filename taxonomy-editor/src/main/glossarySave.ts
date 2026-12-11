// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The desktop glossary save and load with link kinds (t/1622, HLD t1616 §5, §10, §12-13). No Electron import:
// the IPC layer (glossaryLinkIpc.ts) supplies the paths and the transcript, so this runs end to end in a test
// against a throwaway data root.
//
// Save order: validate (flag-aware) -> baseVersion check -> the ONE registry add, if asked (everything inside
// Shared Lib's lock; a guard refusal returns here with nothing written) -> existence check of every link ->
// stamp and write the glossary file. If the file write fails after a successful add, a retry is idempotent on
// (debate id, entry id) and returns the same registry id.

import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { checkGlossaryLinksExist, entryLink, resolveLinkCard } from '../../../lib/debate/glossaryLinks.js';
import type { DebateGlossary } from '../../../lib/debate/debateGlossary.js';
import type { TranscriptEntry } from '../../../lib/debate/types.js';
import type { AuditEvent } from '../../../lib/linkTargets/index.js';
import { desktopLinkKindsEnabled } from './desktopLinkKinds.js';
import { appendDataWriteStrict, appendOrphan } from './dataWriteLog.js';
import {
  assertBaseVersion, checkDebateGlossary, currentGlossaryVersion, fillUpdatedAt, loadGlossaryFile, saveGlossaryFile,
} from './debateGlossaryIO.js';
import type {
  GlossaryLinkCapabilities, GlossaryLinkCard, LoadedDebateGlossary, SaveGlossaryRequestOptions, SavedDebateGlossary,
} from './debateGlossaryTypes.js';
import { DESKTOP_ADMIN_ACTOR } from './glossaryAudit.js';
import { applyRegistryAdd, type RegistryAddDeps } from './glossaryRegistryAdd.js';
import { buildLinkRegistries, linkPathsOf, type LinkDirs } from './linkRegistries.js';

export interface GlossarySaveDeps {
  /** The debates folder holding debate-<id>-glossary.json. */
  debatesDir: string;
  dirs: LinkDirs;
  /** The data root: where data-writes.jsonl and the registry lock live. */
  dataRoot: string;
  env: Record<string, string | undefined>;
  /** Receives the resolver's WARN for a link that does not resolve. */
  warn: (message: string) => void;
  /** Test seams. */
  add?: RegistryAddDeps['add'];
  now?: string;
}

export function linkCapabilities(env: Record<string, string | undefined>): GlossaryLinkCapabilities {
  return { nonEntityLinks: desktopLinkKindsEnabled(env), registryAdd: true };
}

/** Resolved cards for the linked entries, by glossary entry id. An entry whose link does not resolve has none (a WARN names it). */
export function cardsFor(glossary: DebateGlossary, deps: Pick<GlossarySaveDeps, 'dirs' | 'warn'>): Record<string, GlossaryLinkCard> {
  const linked = glossary.entries.filter((e) => entryLink(e) !== undefined);
  if (linked.length === 0) return {};
  const registries = buildLinkRegistries(deps.dirs);
  const cards: Record<string, GlossaryLinkCard> = {};
  for (const e of linked) {
    const card = resolveLinkCard(entryLink(e)!, registries, (m) => deps.warn(m));
    if (card.found) cards[e.id] = card;
  }
  return cards;
}

export function loadGlossary(debateId: string, deps: GlossarySaveDeps): LoadedDebateGlossary {
  const loaded = loadGlossaryFile(deps.debatesDir, debateId);
  const cards = cardsFor(loaded.glossary, deps);
  return Object.keys(cards).length > 0 ? { ...loaded, cards } : loaded;
}

function actorOf(): string {
  return DESKTOP_ADMIN_ACTOR;
}

export async function saveGlossary(
  debateId: string,
  transcript: readonly TranscriptEntry[],
  glossary: unknown,
  baseVersion: string,
  opts: SaveGlossaryRequestOptions | undefined,
  deps: GlossarySaveDeps,
): Promise<SavedDebateGlossary> {
  const nowIso = deps.now ?? new Date().toISOString();
  const nonEntityLinks = desktopLinkKindsEnabled(deps.env);
  const clean = checkDebateGlossary(fillUpdatedAt(glossary, nowIso), debateId, transcript.length, nonEntityLinks);
  assertBaseVersion(currentGlossaryVersion(deps.debatesDir, debateId), baseVersion);

  // The audit append must succeed or the create fails (t/1646): the strict writer throws and Shared Lib rolls the add back.
  let createdEvent: AuditEvent | undefined;
  const outcome = await applyRegistryAdd(clean, transcript, opts?.registryAdd, {
    paths: linkPathsOf(deps.dirs, deps.dataRoot),
    actor: actorOf(),
    audit: (event: AuditEvent) => { appendDataWriteStrict(deps.dataRoot, event); createdEvent = event; },
    nonEntityLinks,
    add: deps.add,
  });
  if (outcome.refused) return { version: baseVersion, refused: outcome.refused };

  try {
    const issues = checkGlossaryLinksExist(outcome.glossary, buildLinkRegistries(deps.dirs));
    if (issues.length > 0) {
      throw new ActionableError({
        goal: 'Save the debate glossary',
        problem: `a link does not resolve: ${issues.map((i) => `${i.field} ${i.message}`).join('; ')}`,
        location: 'glossarySave',
        nextSteps: ['Pick the link target again from the search results, or write the definition instead'],
      });
    }
    const saved = saveGlossaryFile(deps.debatesDir, debateId, outcome.glossary, baseVersion, transcript.length, {
      now: nowIso, allowNonEntityLinks: nonEntityLinks,
    });
    return { ...saved, ...(outcome.created ? { created: outcome.created } : {}) };
  } catch (err) {
    // The registry entry exists but the glossary never got its link: name it so the reverse script can find it.
    if (createdEvent) {
      deps.warn(`glossary save failed after creating ${createdEvent.kind} ${createdEvent.id} (entry ${createdEvent.glossary_entry_id}); it is orphaned until a retry links it or the reverse script removes it: ${(err as Error).message}`);
      appendOrphan(deps.dataRoot, createdEvent);
    }
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'glossarySave', level: 'error',
      message: `glossary save failed after the registry create${createdEvent ? ` of ${createdEvent.kind} ${createdEvent.id}` : ''}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw err;
  }
}
