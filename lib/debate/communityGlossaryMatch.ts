// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Community glossary backfill, content side (t/1607; Community owns the write helper and the plan CLI, t/1608).
 *
 * Input: Community's read-only plan (one record per published community debate: id, original_id, transcriptSha, version,
 * hasGlossary) and the frozen t/1535 outputs. Output: the per-environment apply file
 *   [{ id, expectedVersion, transcriptSha, glossary, source: 'frozen' }]
 * for every community debate whose transcript equals the local debate it was published from (so the frozen glossary's
 * turn indexes are valid), and the list of the rest, which need their own generation.
 *
 * transcriptSha is the same function as Community's (communityGlossaryWrite.ts, taxonomy-editor server) re-implemented here
 * because lib/debate must not import server code; both are pinned by the same golden vectors so they cannot drift.
 *
 *   tsx lib/debate/communityGlossaryMatch.ts match --plan plan.json --debates-dir D --freeze F --stage-dir S --digest <freeze_digest> --out input.json
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { validateDebateGlossary, type DebateGlossary } from './debateGlossary.js';
import { freezeDigest, lfSha, type BackfillItem } from './glossaryBackfillCore.js';

/** sha256 hex of JSON.stringify(transcript.map(e => [id, speaker, content])): strings or null, CRLF/CR in content to LF, no trim. */
export function transcriptSha(transcript: unknown): string {
  const triples = (Array.isArray(transcript) ? transcript : []).map(raw => {
    const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const s = (v: unknown): string | null => (typeof v === 'string' ? v : null);
    const content = s(e.content);
    return [s(e.id), s(e.speaker), content === null ? null : content.replace(/\r\n?/g, '\n')];
  });
  return crypto.createHash('sha256').update(JSON.stringify(triples)).digest('hex');
}

export interface PlanItem {
  id: string;
  approved_at?: string | null;
  original_id: string | null;
  transcriptSha: string;
  transcriptLength: number;
  hasGlossary: boolean;
  version: string;
}

export interface ApplyEntry { id: string; expectedVersion: string; transcriptSha: string; glossary: DebateGlossary; source: 'frozen' | 'generated' }

export type NeedsReason = 'no_original_id' | 'local_debate_missing' | 'transcript_differs' | 'no_frozen_glossary';

export interface MatchResult {
  entries: ApplyEntry[];
  /** Published debates that already carry a glossary (left alone unless overwrite is asked for by Community's helper). */
  alreadyHave: string[];
  /** Published debates the frozen outputs cannot serve, with why: they need their own generation. */
  needGeneration: { id: string; reason: NeedsReason }[];
}

/** What the matcher needs from the local side, injected so it is testable without the data directory. */
export interface LocalSource {
  /** The local debate's transcript, or undefined when there is no such local debate. */
  transcriptOf(localId: string): unknown;
  /** The frozen (final, reviewed) glossary for a local debate id, or undefined when none (no_terms, excluded, or not in the freeze). */
  frozenGlossaryOf(localId: string): DebateGlossary | undefined;
}

export function matchPlanToFrozen(plan: readonly PlanItem[], local: LocalSource): MatchResult {
  const entries: ApplyEntry[] = [];
  const alreadyHave: string[] = [];
  const needGeneration: MatchResult['needGeneration'] = [];
  for (const item of plan) {
    if (item.hasGlossary) { alreadyHave.push(item.id); continue; }
    if (!item.original_id) { needGeneration.push({ id: item.id, reason: 'no_original_id' }); continue; }
    const transcript = local.transcriptOf(item.original_id);
    if (transcript === undefined) { needGeneration.push({ id: item.id, reason: 'local_debate_missing' }); continue; }
    if (transcriptSha(transcript) !== item.transcriptSha) { needGeneration.push({ id: item.id, reason: 'transcript_differs' }); continue; }
    const frozen = local.frozenGlossaryOf(item.original_id);
    if (!frozen) { needGeneration.push({ id: item.id, reason: 'no_frozen_glossary' }); continue; }
    // The community id is the debate_id (any non-empty string up to 200); the entries' turn indexes are valid because the transcripts match.
    const glossary: DebateGlossary = { ...frozen, debate_id: item.id };
    const checked = validateDebateGlossary(glossary, { transcriptLength: item.transcriptLength });
    if (!checked.ok) { needGeneration.push({ id: item.id, reason: 'no_frozen_glossary' }); continue; }
    entries.push({ id: item.id, expectedVersion: item.version, transcriptSha: item.transcriptSha, glossary: checked.glossary, source: 'frozen' });
  }
  return { entries, alreadyHave, needGeneration };
}

// ── CLI over files ──────────────────────────────────────────

interface FrozenItem { file: string; status: string; outputSha?: string }
interface FreezeFile { items: FrozenItem[]; excluded: string[]; freeze_digest?: string }

/**
 * Binds the matcher to one frozen digest (TL ruling t/1607#5, PI: the backfill reads the t/1535 outputs as they are).
 * Refuses unless the freeze records `expected`, the digest recomputed from its items equals it, and every staged output
 * file still hashes (LF-normalised) to the sha the freeze holds, so a staged file edited after the freeze cannot flow on.
 */
export function assertBoundToDigest(freezePath: string, stageDir: string, expected: string): void {
  const freeze = JSON.parse(fs.readFileSync(freezePath, 'utf8')) as FreezeFile;
  if (freeze.freeze_digest !== expected) throw new Error(`freeze records digest ${freeze.freeze_digest ?? '(none)'}, not the required ${expected}`);
  const recomputed = freezeDigest(freeze.items as BackfillItem[], freeze.excluded);
  if (recomputed !== expected) throw new Error(`freeze items hash to ${recomputed}, not ${expected}: the freeze file was edited after the digest was recorded`);
  const bad: string[] = [];
  for (const i of freeze.items.filter(x => x.status === 'ok' && !freeze.excluded.includes(x.file))) {
    const p = path.join(stageDir, i.file);
    if (!fs.existsSync(p) || lfSha(fs.readFileSync(p, 'utf8')) !== i.outputSha) bad.push(i.file);
  }
  if (bad.length > 0) throw new Error(`${bad.length} staged output(s) differ from the frozen sha (first: ${bad[0]})`);
}

/** Local debates and frozen outputs read from disk: the debates directory, the freeze record and the stage directory. */
export function localSourceFromDisk(debatesDir: string, freezePath: string, stageDir: string): LocalSource {
  const freeze = JSON.parse(fs.readFileSync(freezePath, 'utf8')) as FreezeFile;
  const okFiles = new Set(freeze.items.filter(i => i.status === 'ok' && !freeze.excluded.includes(i.file)).map(i => i.file));
  const fileOf = (id: string): string => `debate-${id}.json`;
  return {
    transcriptOf: id => {
      const p = path.join(debatesDir, fileOf(id));
      if (!fs.existsSync(p)) return undefined;
      try { return (JSON.parse(fs.readFileSync(p, 'utf8')) as { transcript?: unknown }).transcript ?? []; } catch { return undefined; }
    },
    frozenGlossaryOf: id => {
      if (!okFiles.has(fileOf(id))) return undefined;
      const p = path.join(stageDir, fileOf(id));
      if (!fs.existsSync(p)) return undefined;
      return (JSON.parse(fs.readFileSync(p, 'utf8')) as { glossary?: DebateGlossary }).glossary;
    },
  };
}

export function main(argv: string[]): void {
  const [mode, ...rest] = argv;
  const get = (n: string): string => { const i = rest.indexOf(`--${n}`); const v = i >= 0 ? rest[i + 1] : undefined; if (!v) throw new Error(`Missing --${n}`); return v; };
  if (mode !== 'match') throw new Error('Mode must be match');
  assertBoundToDigest(get('freeze'), get('stage-dir'), get('digest'));
  const raw = JSON.parse(fs.readFileSync(get('plan'), 'utf8')) as { items?: PlanItem[] } | PlanItem[];
  const plan = Array.isArray(raw) ? raw : (raw.items ?? []);
  const res = matchPlanToFrozen(plan, localSourceFromDisk(get('debates-dir'), get('freeze'), get('stage-dir')));
  fs.writeFileSync(get('out'), `${JSON.stringify(res.entries, null, 2)}\n`);
  const reasons: Record<string, number> = {};
  for (const n of res.needGeneration) reasons[n.reason] = (reasons[n.reason] ?? 0) + 1;
  fs.writeFileSync(`${get('out')}.needs-generation.json`, `${JSON.stringify(res.needGeneration, null, 2)}\n`);
  console.log(JSON.stringify({ mode: 'match', planned: plan.length, frozen: res.entries.length, alreadyHave: res.alreadyHave.length, needGeneration: res.needGeneration.length, reasons }, null, 1));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); }
}
