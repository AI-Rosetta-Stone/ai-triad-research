// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Rollback for non-entity glossary links (t/1616 HLD §10.1). With GLOSSARY_LINK_KINDS on, a rollback to a build
 * without the new validator needs the flag off and every non-entity link turned back into a plain text term first,
 * or that build refuses the whole glossary. Written and rehearsed BEFORE the flag goes on.
 *
 * `rollbackNonEntityLinks` is the pure step (also usable on hosted copies); the CLI applies it to the admin
 * glossary files (`debate-<id>-glossary.json`) and to the `glossary` key of the debate documents (`debate-<id>.json`: community blobs, desktop sessions) of a debates dir:
 *
 *   node ... glossaryLinkRollback.ts <dry-run|apply|restore> --debates-dir D [--data-root R] [--backup-dir B]
 *
 * dry-run (default) writes nothing. apply needs a durable --backup-dir (never temp), saves each file's exact prior
 * bytes there BEFORE rewriting it, reads the result back, validates it, and STOPS at the first file that fails.
 * It is idempotent: a file with no non-entity link is left alone. restore puts the saved bytes back.
 * An entry whose link no longer resolves has no card to take a definition from, so it is dropped and listed
 * (its original is in the backup).
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateDebateGlossary, type DebateGlossary, type DebateGlossaryEntry } from './debateGlossary.js';
import { assertDurable } from './glossaryBackfillCli.js';
import { entryLink, resolveLinkCard, makeLineageLookup, type LinkRegistries } from './glossaryLinks.js';

export interface RollbackChange {
  id: string;
  term: string;
  from: string;
  action: 'to_text' | 'dropped_unresolved';
}

const MAX_WORDS = 60;

/** A card summary as a valid plain-text definition: no markup or link characters, at most 60 words. */
function asDefinition(label: string, summary: string | undefined, kind: string): string | undefined {
  const body = (summary ?? '').replace(/[<>`]|\*\*|__|\]\(|\[|\]|https?:\/\/\S*|www\.\S*/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!body) return undefined;
  const text = kind === 'lineage' ? `Intellectual lineage category: ${body}` : body;
  const words = text.split(' ');
  return (words.length > MAX_WORDS ? `${words.slice(0, MAX_WORDS - 1).join(' ')}…` : text) || label;
}

/**
 * Turns every non-entity link entry into a text entry (definition from the resolved card) and returns the changes.
 * Entity links and entries without a link are returned unchanged, so running it twice changes nothing the second time.
 */
export function rollbackNonEntityLinks(g: DebateGlossary, registries: LinkRegistries, now: string = new Date().toISOString()): { glossary: DebateGlossary; changes: RollbackChange[] } {
  const changes: RollbackChange[] = [];
  const entries: DebateGlossaryEntry[] = [];
  for (const e of g.entries) {
    const link = entryLink(e);
    if (!link || link.kind === 'entity') { entries.push(e); continue; }
    const from = `${link.kind}:${link.id}`;
    const card = resolveLinkCard(link, registries);
    const definition = card.found ? asDefinition(card.label, card.summary, link.kind) : undefined;
    if (!definition) { changes.push({ id: e.id, term: e.term, from, action: 'dropped_unresolved' }); continue; }
    const { link: _link, entity_ref: _ref, ...rest } = e;
    entries.push({ ...rest, kind: 'text', definition, updated_at: now });
    changes.push({ id: e.id, term: e.term, from, action: 'to_text' });
  }
  return { glossary: { ...g, entries }, changes };
}

// ---- CLI -------------------------------------------------------------------------------------------------

const ADMIN_FILE = /^debate-.+-glossary\.json$/;
const DEBATE_FILE = /^debate-.+\.json$/; // the admin files and the debate documents that carry a glossary key
const MANIFEST = 'link-rollback-manifest.json';

function fail(message: string): never { throw new Error(message); }
const readJson = (p: string): unknown => JSON.parse(fs.readFileSync(p, 'utf8'));

function loadOrgs(dataRoot: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const f of ['organizations.json']) {
    const p = path.join(dataRoot, 'taxonomy', 'Origin', f);
    if (!fs.existsSync(p)) continue;
    const j = readJson(p) as { organizations?: Record<string, unknown>[] };
    out.push(...(j.organizations ?? []));
  }
  return out;
}

/** Registries over the local data root (organizations, dictionary, lineage). Entity links are never rolled back. */
export function registriesFromDataRoot(dataRoot: string): LinkRegistries {
  const orgs = new Map(loadOrgs(dataRoot).map(o => [String(o.id), o]));
  const dictDir = path.join(dataRoot, 'dictionary', 'standardized');
  const dict = new Map<string, Record<string, unknown>>();
  if (fs.existsSync(dictDir)) {
    for (const f of fs.readdirSync(dictDir).filter(x => x.endsWith('.json'))) {
      const r = readJson(path.join(dictDir, f)) as Record<string, unknown>;
      if (typeof r.canonical_form === 'string') dict.set(r.canonical_form, r);
    }
  }
  const lp = path.join(dataRoot, 'taxonomy', 'Origin', 'lineage_categories.json');
  const lineage = fs.existsSync(lp) ? makeLineageLookup(readJson(lp) as Parameters<typeof makeLineageLookup>[0]) : undefined;
  return {
    organization: id => orgs.get(id),
    vocabulary: c => dict.get(c),
    ...(lineage ? { lineage } : {}),
  };
}

interface Plan { file: string; raw: string; next: string; changes: RollbackChange[] }

/**
 * The glossary of a file and how to put a rewritten one back: an admin file (`debate-<id>-glossary.json`) IS the
 * glossary; any other `debate-<id>.json` (a community blob, a desktop session) holds it under a `glossary` key.
 */
function glossaryOf(file: string, doc: Record<string, unknown>): { glossary: unknown; put: (g: DebateGlossary) => unknown } | undefined {
  if (ADMIN_FILE.test(file)) return { glossary: doc, put: g => g };
  if (doc.glossary === undefined || doc.glossary === null) return undefined;
  return { glossary: doc.glossary, put: g => ({ ...doc, glossary: g }) };
}

function planFile(file: string, raw: string, registries: LinkRegistries): Plan | undefined {
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const doc = JSON.parse(raw.slice(bom.length)) as Record<string, unknown>;
  const found = glossaryOf(file, doc);
  if (!found) return undefined;
  const parsed = validateDebateGlossary(found.glossary, { allowNonEntityLinks: true });
  if (!parsed.ok) fail(`${file}: not a valid glossary even with links allowed: ${parsed.issues.slice(0, 2).map(i => `${i.field} ${i.message}`).join('; ')}`);
  if (!parsed.glossary.entries.some(e => { const l = entryLink(e); return l && l.kind !== 'entity'; })) return undefined;
  // Rewrite the STORED glossary, not the validator's cleaned copy: that one drops every field the validator does not know
  // (audit stamps, _saveVersion), which a rollback must not lose. Only the entries with a non-entity link change.
  const { glossary, changes } = rollbackNonEntityLinks(found.glossary as DebateGlossary, registries);
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const tail = /\n$/.test(raw) ? eol : '';
  const next = `${bom}${JSON.stringify(found.put(glossary), null, 2).split('\n').join(eol)}${tail}`;
  return { file, raw, next, changes };
}

function assertRolledBack(file: string, text: string): void {
  const doc = JSON.parse(text.replace(/^﻿/, '')) as Record<string, unknown>;
  const v = validateDebateGlossary(glossaryOf(file, doc)?.glossary); // default options: the OLD reader's rules
  if (!v.ok) fail(`${file}: the rewritten file is not valid for a reader without non-entity links: ${v.issues.slice(0, 2).map(i => `${i.field} ${i.message}`).join('; ')}`);
}

export interface RollbackArgs { mode: 'dry-run' | 'apply' | 'restore'; debatesDir: string; dataRoot?: string; backupDir?: string; allowTempBackup?: boolean }

export function runRollback(a: RollbackArgs, registries?: LinkRegistries): { mode: string; scanned: number; files: number; changes: number; dropped: number } {
  if (a.mode === 'restore') {
    const dir = a.backupDir ?? fail('Missing --backup-dir');
    const m = readJson(path.join(dir, MANIFEST)) as { files: string[] };
    for (const f of m.files) {
      const bytes = fs.readFileSync(path.join(dir, f));
      fs.writeFileSync(path.join(a.debatesDir, f), bytes);
      if (!fs.readFileSync(path.join(a.debatesDir, f)).equals(bytes)) fail(`${f}: restored bytes differ from the backup`);
    }
    return { mode: 'restore', scanned: m.files.length, files: m.files.length, changes: 0, dropped: 0 };
  }
  const regs = registries ?? registriesFromDataRoot(a.dataRoot ?? process.env.AI_TRIAD_DATA_ROOT ?? fail('Missing --data-root (or AI_TRIAD_DATA_ROOT)'));
  const names = fs.readdirSync(a.debatesDir).filter(f => DEBATE_FILE.test(f));
  const plans = names.flatMap(f => { const p = planFile(f, fs.readFileSync(path.join(a.debatesDir, f), 'utf8'), regs); return p ? [p] : []; });
  const count = plans.flatMap(p => p.changes);
  const summary = { scanned: names.length, files: plans.length, changes: count.length, dropped: count.filter(c => c.action === 'dropped_unresolved').length };
  if (a.mode === 'dry-run') { console.log(JSON.stringify({ mode: 'dry-run', ...summary, detail: plans.map(p => ({ file: p.file, changes: p.changes })) }, null, 1)); return { mode: 'dry-run', ...summary }; }
  const dir = a.backupDir ?? fail('Missing --backup-dir');
  if (!a.allowTempBackup) assertDurable(dir);
  fs.mkdirSync(dir, { recursive: true });
  const done: string[] = [];
  for (const p of plans) {
    fs.writeFileSync(path.join(dir, p.file), p.raw); // the exact prior bytes, saved BEFORE the write
    done.push(p.file);
    fs.writeFileSync(path.join(dir, MANIFEST), `${JSON.stringify({ created_at: new Date().toISOString(), files: done }, null, 2)}\n`);
    fs.writeFileSync(path.join(a.debatesDir, p.file), p.next);
    const back = fs.readFileSync(path.join(a.debatesDir, p.file), 'utf8');
    if (back !== p.next) fail(`${p.file}: read-back differs from what was written; stopped (restore with --backup-dir ${dir})`);
    assertRolledBack(p.file, back);
  }
  fs.writeFileSync(path.join(dir, 'KEEP.txt'), 'KEEP. Prior bytes of the glossary files changed by glossaryLinkRollback (t/1616). Delete only once the rollback is accepted.\n');
  console.log(JSON.stringify({ mode: 'apply', ...summary, dir }));
  return { mode: 'apply', ...summary };
}

function main(argv: string[]): void {
  const [m, ...rest] = argv;
  const get = (n: string): string | undefined => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
  const mode = (m ?? 'dry-run') as RollbackArgs['mode'];
  if (!['dry-run', 'apply', 'restore'].includes(mode)) fail('Mode must be dry-run, apply or restore');
  runRollback({ mode, debatesDir: get('debates-dir') ?? fail('Missing --debates-dir'), dataRoot: get('data-root'), backupDir: get('backup-dir'), allowTempBackup: rest.includes('--allow-temp-backup') });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); }
}
