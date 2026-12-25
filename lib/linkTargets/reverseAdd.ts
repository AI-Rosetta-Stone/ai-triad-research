// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Reverse an add made by addToRegistry (t/1620; HLD t1616 §12.3, §13.4). Finds the entry by the
// glossary key (debate id + glossary entry id) or by its registry id, and removes it only when:
//   * the content hash the caller holds (from the audit line) still matches the record on disk;
//   * no glossary entry links to it, or the caller passes `unlink` (the injected deps turn each such
//     entry back into a text term first);
//   * nothing derived from it exists (embeddings, mention indexes, used_by_nodes), or `force`.
// DRY RUN by default: nothing changes unless `execute` is true. Only entries this feature created can be
// reversed (an entity/org needs created_via; a term needs its coinage-log note), so a curated registry
// record can never be removed by this path.

import path from 'node:path';
import { atomicWrite, readJsonFile, sha256Hex, withLock } from './fileOps.js';
import { fileExists, readText, removeFile } from './linkFiles.js';
import { COINED_BY, dataRootOf, debateRefOf, glossaryAddKey, type AddKind, type AuditEvent, type LinkPaths } from './addEntry.js';

export interface InboundLink { debate_id?: string; entry_id: string; where: 'local' | 'community'; /** Where the linking glossary file is, when the finder knows. */ file?: string }

/** Injected because the glossary files live outside lib (ElectronMain and Community own them). */
export interface ReverseDeps {
  findInboundLinks(kind: AddKind, id: string): InboundLink[] | Promise<InboundLink[]>;
  /** Turn the linking glossary entry back into a text term; `replacement.definition` is the removed record's own definition. */
  unlinkEntry(link: InboundLink, replacement: { definition: string }): void | Promise<void>;
}

export type ReverseSelector = { debateId: string; entryId: string } | { id: string };

export interface ReverseOptions {
  /** sha256 of the record as it was written (the audit event's contentHash). REQUIRED. */
  contentHash: string;
  deps: ReverseDeps;
  actor: string;
  audit?: (event: AuditEvent) => void;
  execute?: boolean;
  unlink?: boolean;
  force?: boolean;
  /** Files scanned for the id (entity_embeddings.json, entity_mentions.json, sense_embeddings.json). */
  derivedFiles?: string[];
  now?: () => Date;
}

export type ReverseResult =
  | { status: 'dry_run' | 'removed'; kind: AddKind; id: string; links: InboundLink[]; derived: string[] }
  | { status: 'not_found' }
  | { refused: 'hash_required' | 'changed' | 'referenced'; kind?: AddKind; id?: string; links?: InboundLink[]; derived?: string[] };

interface Found {
  kind: AddKind;
  id: string;
  /** The text whose sha256 is the content hash. */
  hashText: string;
  /** The record's own definition (entity/org description, term definition), for an unlinked glossary entry. */
  definition: string;
  usedByNodes: number;
  remove(): { file: string; before: string; after: string };
}

function findEntityOrOrg(kind: 'entity' | 'organization', file: string, root: string, match: (r: Record<string, unknown>) => boolean): Found | undefined {
  const loaded = readJsonFile<{ entity_count?: number; org_count?: number; last_modified?: string; entities?: Record<string, unknown>[]; organizations?: Record<string, unknown>[] }>(file, root);
  const list = (kind === 'entity' ? loaded.data.entities : loaded.data.organizations) ?? [];
  const idx = list.findIndex((r) => (r.created_via as { key?: string } | undefined)?.key !== undefined && match(r));
  if (idx < 0) return undefined;
  const record = list[idx];
  return {
    kind, id: String(record.id), hashText: JSON.stringify(record), definition: String(record.description ?? ''), usedByNodes: 0,
    remove: () => {
      list.splice(idx, 1);
      if (kind === 'entity') loaded.data.entity_count = list.length; else loaded.data.org_count = list.length;
      loaded.data.last_modified = new Date().toISOString();
      const text = loaded.serialize(loaded.data);
      atomicWrite(file, text, { root });
      return { file, before: loaded.version, after: sha256Hex(text) };
    },
  };
}

function findTerm(p: LinkPaths, selector: ReverseSelector, key: string | undefined, logText: string): Found | undefined {
  const lines = logText.split(/\r?\n/);
  const line = lines.find((l) => (key !== undefined ? l.includes(`key ${key}`) : 'id' in selector && l.includes(`**${selector.id.replace(/^term:/, '')}**`)) && l.includes('by desktop admin; key '));
  const canonical = line ? /\*\*([a-z0-9_]+)\*\*/.exec(line)?.[1] : undefined;
  if (!canonical) return undefined;
  const termFile = path.join(p.dictionaryStandardizedDir, `${canonical}.json`);
  const root = dataRootOf(p);
  if (!fileExists(termFile, root)) return undefined;
  const text = readText(termFile, root);
  const record = JSON.parse(text) as { used_by_nodes?: unknown[]; definition?: string };
  return {
    kind: 'vocabulary', id: `term:${canonical}`, hashText: text, definition: record.definition ?? '', usedByNodes: record.used_by_nodes?.length ?? 0,
    remove: () => {
      removeFile(termFile, root);
      return { file: termFile, before: sha256Hex(text), after: '' };
    },
  };
}

function scanDerived(found: Found, files: string[] | undefined, root: string): string[] {
  const token = JSON.stringify(found.kind === 'vocabulary' ? found.id.replace(/^term:/, '') : found.id);
  const hits = (files ?? []).filter((f) => fileExists(f, root) && readText(f, root).includes(token)).map((f) => path.basename(f));
  if (found.usedByNodes > 0) hits.push(`used_by_nodes (${found.usedByNodes})`);
  return hits;
}

function locate(p: LinkPaths, selector: ReverseSelector, key: string | undefined): Found | undefined {
  const byId = 'id' in selector ? selector.id : undefined;
  const matchRecord = (r: Record<string, unknown>) => (key !== undefined ? (r.created_via as { key?: string }).key === key : r.id === byId);
  const wants = (prefix: string): boolean => byId === undefined || byId.startsWith(prefix);
  return (
    (wants('ent-') ? findEntityOrOrg('entity', p.entitiesFile, dataRootOf(p), matchRecord) : undefined) ??
    (wants('org-') ? findEntityOrOrg('organization', p.organizationsFile, dataRootOf(p), matchRecord) : undefined) ??
    (wants('term:') ? findTerm(p, selector, key, readText(p.coinageLogFile, dataRootOf(p))) : undefined)
  );
}

export async function reverseAdd(p: LinkPaths, selector: ReverseSelector, opts: ReverseOptions): Promise<ReverseResult> {
  if (!opts.contentHash) return { refused: 'hash_required' };
  const key = 'debateId' in selector ? glossaryAddKey(selector.debateId, selector.entryId) : undefined;
  return withLock(p.lockFile, async (): Promise<ReverseResult> => {
    const found = locate(p, selector, key);
    if (!found) return { status: 'not_found' };
    if (sha256Hex(found.hashText) !== opts.contentHash) return { refused: 'changed', kind: found.kind, id: found.id };
    const links = await opts.deps.findInboundLinks(found.kind, found.id);
    const derived = scanDerived(found, opts.derivedFiles, dataRootOf(p));
    if ((links.length > 0 && !opts.unlink) || (derived.length > 0 && !opts.force)) {
      return { refused: 'referenced', kind: found.kind, id: found.id, links, derived };
    }
    if (!opts.execute) return { status: 'dry_run', kind: found.kind, id: found.id, links, derived };
    for (const l of links) await opts.deps.unlinkEntry(l, { definition: found.definition });
    const removed = found.remove();
    if (found.kind === 'vocabulary') appendReversalNote(p, found, key, (opts.now ?? (() => new Date()))());
    opts.audit?.({
      file: removed.file, op: 'delete', kind: found.kind, id: found.id, glossary_entry_id: 'entryId' in selector ? selector.entryId : '',
      debate_ref: 'debateId' in selector ? debateRefOf(selector.debateId) : '', actor: opts.actor, contentHash: opts.contentHash,
      versionBefore: removed.before, versionAfter: removed.after,
    });
    return { status: 'removed', kind: found.kind, id: found.id, links, derived };
  });
}

/** The coinage log is append-only: a removal adds a note, it never edits the original entry. */
function appendReversalNote(p: LinkPaths, found: Found, key: string | undefined, now: Date): void {
  const root = dataRootOf(p);
  const text = readText(p.coinageLogFile, root);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let max = 0;
  for (const m of text.matchAll(/log-entry-(\d+)/g)) max = Math.max(max, Number(m[1]));
  const next = `log-entry-${String(max + 1).padStart(3, '0')}`;
  const date = now.toISOString().slice(0, 10);
  const note = `- ${next}: **${found.id.replace(/^term:/, '')}** reversed — removed by ${COINED_BY}${key ? `; key ${key}` : ''}. Colloquial: none.`;
  atomicWrite(p.coinageLogFile, `${text.replace(/\s+$/, '')}${eol}${eol}## ${date} Reversed provisional terms (t/1616)${eol}${eol}${note}${eol}`, { root });
}
