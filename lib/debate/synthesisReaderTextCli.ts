// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Reader-text cleanup of stored debates (t/1895): a READ-ONLY dry run by default, and a copy-out mode for the data mutation.
 *
 *   node lib/debate/synthesisReaderTextCli.ts --dir <folder of debate-*.json> [--report <file>] [--out <folder>]
 *
 * Dry run (no --out): reads every debate-*.json (glossary files skipped), runs the same cleaner the synthesis phases run, and prints counts and ids:
 * debates with changed fields (and how many fields), degraded phases, empty Phase 1 with preferences, Phase 1 raw reply unparseable. Nothing is written
 * except the optional --report. With --out, each CHANGED debate is written there as a cleaned COPY (never in place); the caller applies the copies
 * under the data-mutation rules. Degraded and empty debates are only reported, never regenerated.
 *
 * What is cleaned in a debate: every reader field of each `metadata.synthesis` (synthesisReaderText.ts), and the same change in the synthesis entry's
 * `content` markdown wherever a changed field's old text appears in it. The markdown's argument-map section keeps its claim ids (they are labels there).
 */

import fs from 'node:fs';
import path from 'node:path';
import { isDebateSidecarFile } from './debateSidecarFiles.js';
import { sanitizeSynthesisReaderText } from './synthesisReaderText.js';
import { checkSessionTopic } from './sessionTopic.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

type Rec = Record<string, any>;

export interface DebateScan {
  id: string;
  fieldsChanged: number;
  /** Field changes carried into the stored markdown, and changed fields whose old text the markdown does not hold. */
  contentReplacements: number;
  contentNotFound: number;
  degradedPhases: string[];
  emptyPhase1WithPreferences: boolean;
  phase1RawUnparseable: boolean;
}

/**
 * The synthesis entry's markdown with each CHANGED field's old text replaced by its cleaned text. Only text that was a reader field is touched: the
 * argument-map section lists claim ids on purpose (**C8** (Safetyist) ...) and must keep them. Returns how many replacements applied; a changed
 * field whose old text is not found in the markdown is counted as not found.
 */
export function carryChangesIntoContent(content: string, changes: readonly { before: string; after: string }[]): { text: string; applied: number; notFound: number } {
  let text = content;
  let applied = 0;
  let notFound = 0;
  for (const { before, after } of changes) {
    if (!text.includes(before)) { notFound++; continue; }
    text = text.split(before).join(after);
    applied++;
  }
  return { text, applied, notFound };
}

function phase1RawUnparseable(d: Rec): boolean {
  const entry = Object.values(d.diagnostics?.entries ?? {}).find((x: any) => String(x?.raw_response ?? '').includes('"extract"')) as Rec | undefined;
  if (!entry) return false;
  try { JSON.parse(JSON.parse(entry.raw_response).extract); return false; } catch { return true; }
}

/** The synthesis health flags of one entry: degraded phases, and an empty Phase 1 with preferences (then whether its raw reply parses). */
function noteHealth(scan: DebateScan, s: Rec, d: Rec): void {
  if (Array.isArray(s.degraded_phases)) scan.degradedPhases.push(...s.degraded_phases);
  const noDisagreements = !Array.isArray(s.areas_of_disagreement) || s.areas_of_disagreement.length === 0;
  if (!noDisagreements || !Array.isArray(s.preferences) || s.preferences.length === 0) return;
  scan.emptyPhase1WithPreferences = true;
  scan.phase1RawUnparseable = phase1RawUnparseable(d);
}

/** Scans one parsed debate; with `clean` true the debate is cleaned IN MEMORY (the caller decides whether to write it). */
export function scanDebate(d: Rec, clean: boolean): DebateScan {
  const scan: DebateScan = { id: String(d.id ?? ''), fieldsChanged: 0, contentReplacements: 0, contentNotFound: 0, degradedPhases: [], emptyPhase1WithPreferences: false, phase1RawUnparseable: false };
  // t/2879: this tool cleans AI-topic debates; a debate of another topic is left as it is (checkSessionTopic records the WARN).
  if (!checkSessionTopic(d as { id?: string; topic_id?: string }, BUILTIN_AI_CONTEXT.id, 'synthesisReaderTextCli').ok) return scan;
  for (const e of (d.transcript ?? []) as Rec[]) {
    const s = e?.metadata?.synthesis as Rec | undefined;
    if (!s) continue;
    const target = clean ? s : JSON.parse(JSON.stringify(s));
    const changes: { before: string; after: string }[] = [];
    scan.fieldsChanged += sanitizeSynthesisReaderText(target, BUILTIN_AI_CONTEXT, undefined, (before, after) => changes.push({ before, after }));
    if (typeof e.content === 'string' && changes.length > 0) {
      const c = carryChangesIntoContent(e.content, changes);
      scan.contentReplacements += c.applied;
      scan.contentNotFound += c.notFound;
      if (clean) e.content = c.text;
    }
    noteHealth(scan, s, d);
  }
  return scan;
}

export interface FolderReport {
  scanned: number;
  withSynthesis: number;
  unreadable: string[];
  changed: DebateScan[];
  degraded: DebateScan[];
  emptyPhase1WithPreferences: DebateScan[];
  phase1RawUnparseable: DebateScan[];
}

/** The cleaned debate written the way the file was: the same line ending (CRLF files stay CRLF) and the same final newline, so only the cleaned text differs in a diff (t/1895, element 6 of the data-mutation playbook). */
export function serialiseLike(raw: string, data: Rec): string {
  const crlf = raw.includes('\r\n');
  const body = JSON.stringify(data, null, 2);
  const eol = crlf ? '\r\n' : '\n';
  return (crlf ? body.replace(/\n/g, '\r\n') : body) + (raw.endsWith(eol) ? eol : '');
}

export function scanFolder(dir: string, outDir?: string): FolderReport {
  const report: FolderReport = { scanned: 0, withSynthesis: 0, unreadable: [], changed: [], degraded: [], emptyPhase1WithPreferences: [], phase1RawUnparseable: [] };
  for (const f of fs.readdirSync(dir).filter(n => /^debate-.*\.json$/.test(n) && !isDebateSidecarFile(n))) {
    report.scanned++;
    let d: Rec;
    let raw = '';
    try { raw = fs.readFileSync(path.join(dir, f), 'utf8'); d = JSON.parse(raw); } catch { report.unreadable.push(f); continue; }
    if (!(d.transcript ?? []).some((e: Rec) => e?.metadata?.synthesis)) continue;
    report.withSynthesis++;
    const scan = scanDebate(d, outDir !== undefined);
    if (scan.fieldsChanged > 0) {
      report.changed.push(scan);
      if (outDir) { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, f), serialiseLike(raw, d)); }
    }
    if (scan.degradedPhases.length) report.degraded.push(scan);
    if (scan.emptyPhase1WithPreferences) report.emptyPhase1WithPreferences.push(scan);
    if (scan.phase1RawUnparseable) report.phase1RawUnparseable.push(scan);
  }
  return report;
}

export function summaryOf(r: FolderReport): Record<string, unknown> {
  const ids = (a: DebateScan[]) => a.map(x => x.id);
  return {
    scanned: r.scanned, withSynthesis: r.withSynthesis, unreadable: r.unreadable.length,
    changedDebates: r.changed.length, changedFields: r.changed.reduce((n, x) => n + x.fieldsChanged, 0), contentReplacements: r.changed.reduce((n, x) => n + x.contentReplacements, 0), contentNotFound: r.changed.reduce((n, x) => n + x.contentNotFound, 0),
    degradedDebates: r.degraded.length, emptyPhase1WithPreferences: r.emptyPhase1WithPreferences.length, phase1RawUnparseable: r.phase1RawUnparseable.length,
    ids: { changed: ids(r.changed), degraded: ids(r.degraded), emptyPhase1WithPreferences: ids(r.emptyPhase1WithPreferences), phase1RawUnparseable: ids(r.phase1RawUnparseable) },
  };
}

function arg(name: string): string | undefined { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; }

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]).replace(/\\/g, '/'))) {
  const dir = arg('dir');
  if (!dir) { console.error('Usage: synthesisReaderTextCli.ts --dir <folder of debate-*.json> [--report <file>] [--out <folder>]'); process.exitCode = 2; }
  else {
    const report = scanFolder(path.resolve(dir), arg('out') ? path.resolve(arg('out') as string) : undefined);
    const summary = summaryOf(report);
    if (arg('report')) fs.writeFileSync(path.resolve(arg('report') as string), JSON.stringify(summary, null, 1));
    console.log(JSON.stringify({ ...summary, ids: undefined }, null, 1));
    console.log(`ids written to ${arg('report') ?? '(no --report given)'}`);
  }
}
