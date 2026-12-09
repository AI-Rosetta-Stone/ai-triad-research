// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Reverse a glossary "Also add" (t/1620; HLD t1616 §12.3, §13.4). Human-run command over reverseAdd.
 *
 *   npx tsx <ABSOLUTE path to this file> --data-root R (--debate-id D --entry-id E | --id ent-468|org-026|term:x)
 *       --content-hash H [--actor NAME] [--debates-dir DIR] [--execute] [--unlink --backup-dir B] [--force] [--audit-file F]
 *
 * DRY RUN unless --execute: it prints what it would remove and what links to it, and changes nothing.
 * --content-hash is the `contentHash` of the entry's audit line (data-writes.jsonl); a record edited since is refused.
 * Inbound links are the entries of the admin glossary files (`debate-<id>-glossary.json` in --debates-dir, default
 * <data-root>/debates) whose link/entity_ref names the id. Without --unlink a link blocks the removal; --unlink turns each
 * such entry back into a text term (definition from the removed record) after saving the file's exact prior bytes to
 * --backup-dir (required, durable). Hosted and community copies are NOT reached from here: list them and unlink
 * them through the server. Each removal appends one line to --audit-file (default <data-root>/data-writes.jsonl).
 * Exit codes: 0 done or dry run or not found, 2 refused (hash, links, derived data), 3 bad arguments, 1 unexpected error.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFile, atomicWrite } from './fileOps.js';
import { reverseAdd, type InboundLink, type ReverseDeps, type ReverseSelector } from './reverseAdd.js';
import type { AuditEvent, LinkPaths } from './addEntry.js';
import { ActionableError, errorMessage } from '../debate/errors.js';
import { entryLink } from '../debate/glossaryLinks.js';
import type { GlossaryLink } from '../debate/debateGlossary.js';

export interface CliArgs {
  dataRoot: string;
  selector: ReverseSelector;
  contentHash: string;
  actor: string;
  debatesDir: string;
  execute: boolean;
  unlink: boolean;
  force: boolean;
  backupDir?: string;
  auditFile: string;
}

const VALUE_FLAGS = new Set(['--data-root', '--debate-id', '--entry-id', '--id', '--content-hash', '--actor', '--debates-dir', '--backup-dir', '--audit-file']);
const SWITCHES = new Set(['--execute', '--unlink', '--force']);

function argProblem(v: Map<string, string>, on: Set<string>): string | undefined {
  if (!v.get('--data-root')) return '--data-root is required';
  if (!v.get('--content-hash')) return "--content-hash is required (the contentHash of the entry's audit line)";
  const hasPair = Boolean(v.get('--debate-id') && v.get('--entry-id'));
  if (!v.get('--id') && !hasPair) return 'give --id, or --debate-id with --entry-id';
  if (v.get('--id') && (v.get('--debate-id') || v.get('--entry-id'))) return 'give --id OR --debate-id with --entry-id, not both';
  if (on.has('--execute') && on.has('--unlink') && !v.get('--backup-dir')) return '--unlink with --execute needs a durable --backup-dir';
  return undefined;
}

/** Parse argv; returns the args or a message naming what is wrong. */
export function parseCliArgs(argv: string[]): CliArgs | string {
  const v = new Map<string, string>();
  const on = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (SWITCHES.has(a)) on.add(a);
    else if (VALUE_FLAGS.has(a) && argv[i + 1] !== undefined) v.set(a, argv[++i]);
    else return `unknown or incomplete argument: ${a}`;
  }
  const problem = argProblem(v, on);
  if (problem) return problem;
  const dataRoot = v.get('--data-root') as string;
  const contentHash = v.get('--content-hash') as string;
  const id = v.get('--id');
  const debateId = v.get('--debate-id');
  const entryId = v.get('--entry-id');
  return {
    dataRoot, contentHash, selector: id ? { id } : { debateId: debateId as string, entryId: entryId as string },
    actor: v.get('--actor') ?? 'reverse-cli', debatesDir: v.get('--debates-dir') ?? path.join(dataRoot, 'debates'),
    execute: on.has('--execute'), unlink: on.has('--unlink'), force: on.has('--force'), backupDir: v.get('--backup-dir'),
    auditFile: v.get('--audit-file') ?? path.join(dataRoot, 'data-writes.jsonl'),
  };
}

/**
 * Data derived from a registry entry: its embedding, the mentions indexed for it, and the EDGES that name it (a taxonomy edge or
 * an organization edge or stance claim would dangle once the entry is removed; Second Opinion t/1646). Scanned by id.
 */
export function derivedFilesFor(root: string): string[] {
  const tax = path.join(root, 'taxonomy', 'Origin');
  return [
    path.join(tax, 'entity_embeddings.json'), path.join(tax, 'entity_mentions.json'), path.join(root, 'dictionary', 'sense_embeddings.json'),
    path.join(tax, 'edges.json'), path.join(tax, 'organization_edges.json'), path.join(tax, 'organization_stance_claims.json'),
  ];
}

export function pathsFromDataRoot(dataRoot: string): LinkPaths {
  const tax = path.join(dataRoot, 'taxonomy', 'Origin');
  return {
    entitiesFile: path.join(tax, 'entities.json'), organizationsFile: path.join(tax, 'organizations.json'), lineageFile: path.join(tax, 'lineage_categories.json'),
    dictionaryStandardizedDir: path.join(dataRoot, 'dictionary', 'standardized'), coinageLogFile: path.join(dataRoot, 'dictionary', 'coinage_log.md'),
    lockFile: path.join(dataRoot, '.link-registry.lock'),
  };
}

interface GlossaryEntry { id: string; kind: string; term?: string; definition?: string; entity_ref?: string; link?: GlossaryLink; [k: string]: unknown }
interface GlossaryFile { debate_id: string; entries: GlossaryEntry[] }

const glossaryFiles = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^debate-.*-glossary\.json$/.test(f)).sort().map((f) => path.join(dir, f)) : [];

/** Does this entry link to (kind, id)? Goes through entryLink(), the one reader of `link` / older `entity_ref`; ids compare without a leading 'term:' (a vocabulary link may carry it or not; no other id has it). */
const linksTo = (e: GlossaryEntry, kind: string, id: string): boolean => {
  const l = entryLink(e);
  const bare = (x: string): string => x.replace(/^term:/, '');
  return l !== undefined && l.kind === kind && bare(l.id) === bare(id);
};

function glossaryDeps(args: CliArgs): ReverseDeps {
  return {
    findInboundLinks: (kind, id) => {
      const out: InboundLink[] = [];
      for (const file of glossaryFiles(args.debatesDir)) {
        const g = readJsonFile<GlossaryFile>(file).data;
        for (const e of g.entries) if (linksTo(e, kind, id)) out.push({ debate_id: g.debate_id, entry_id: e.id, where: 'local', file });
      }
      return out;
    },
    unlinkEntry: (link, replacement) => {
      if (!link.file || !args.backupDir) throw new ActionableError({ goal: 'Unlink a glossary entry', problem: 'the link has no file or no --backup-dir was given', location: 'lib/linkTargets/reverseCli.ts', nextSteps: ['Pass --backup-dir'] });
      const f = readJsonFile<GlossaryFile>(link.file);
      fs.mkdirSync(args.backupDir, { recursive: true });
      const backup = path.join(args.backupDir, `${path.basename(link.file)}.${Date.now()}.bak`);
      fs.copyFileSync(link.file, backup); // exact prior bytes, BEFORE the rewrite
      const entry = f.data.entries.find((e) => e.id === link.entry_id);
      if (!entry) return;
      delete entry.link;
      delete entry.entity_ref;
      entry.kind = 'text';
      entry.definition = replacement.definition;
      atomicWrite(link.file, f.serialize(f.data));
    },
  };
}

function appendAudit(file: string, e: AuditEvent): void {
  const line = { timestamp: new Date().toISOString(), path: e.file, allowed: true, reason: 'glossary-registry-reverse', caller: 'reverseCli', ...e };
  fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
}

export async function runReverseCli(argv: string[], out: (s: string) => void = (s) => process.stdout.write(s)): Promise<number> {
  const args = parseCliArgs(argv);
  if (typeof args === 'string') {
    out(`${JSON.stringify({ error: args })}\n`);
    return 3;
  }
  const root = args.dataRoot;
  try {
    const result = await reverseAdd(pathsFromDataRoot(root), args.selector, {
      contentHash: args.contentHash, deps: glossaryDeps(args), actor: args.actor, execute: args.execute, unlink: args.unlink, force: args.force,
      derivedFiles: derivedFilesFor(root),
      audit: (e) => appendAudit(args.auditFile, e),
    });
    out(`${JSON.stringify({ dryRun: !args.execute, ...result }, null, 2)}\n`);
    return 'refused' in result ? 2 : 0;
  } catch (e) {
    out(`${JSON.stringify({ error: errorMessage(e) })}\n`);
    return 1;
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  void runReverseCli(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
