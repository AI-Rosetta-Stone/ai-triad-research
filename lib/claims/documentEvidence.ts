// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The dual-format document evidence read layer (t/1423, t/1424; design §4.4). The ONLY code that knows both formats.
 *
 * `getDocumentEvidence(docId, reader, opts)` returns one `DocumentEvidence` per document: from the v2 claims store when the
 * document's current run is complete and checked, otherwise from the old summary, and it says which (`format`). Never both.
 * It reads through an injected `EvidenceReader`, so Electron main (local files) and the server (hosted storage) run the same
 * code. Types: documentEvidenceTypes.ts.
 *
 * v2 layout (frozen contract, t/1408; amendment 2 B1): claims/v2/<docId>/current.json names the run; everything else is under
 * claims/v2/<docId>/runs/<runId>/ (manifest.json, canonical.txt, claims.jsonl, enrich/<pass>.<sha12>.jsonl named by
 * manifest.enrich_current). Old format: summaries/<docId>.json (pov_summaries.<pov>.key_points[], factual_claims[]).
 *
 * MANIFEST FIELDS THIS MODULE READS (names to be confirmed by the writer, PowerShell t/1412; a missing one makes the run
 * unusable rather than guessed): aborted, finished_at, canonical_sha256, checks.passed (TL t/1423#5 d), enrich_current,
 * stance_shipped, judge_rate and audit.passed (serving rule, amendment 2 B8.5).
 */

import { createHash } from 'node:crypto';
import { ActionableError } from '../debate/errors.js';
import { displayEndOf } from './displaySpan.js';
import { readCanonicalText } from './canonicalPath.js';
import type {
  Attribution,
  DocumentEvidence,
  EvidenceItem,
  EvidenceOptions,
  EvidenceReader,
  EvidenceSpan,
  EvidenceStatus,
  FallbackReason,
  NodeLink,
} from './documentEvidenceTypes.js';

export const RELATED_MIN_COSINE = 0.45;
const DOC_ID = /^[A-Za-z0-9._-]+$/;
const POV_CODE = { accelerationist: 'acc', safetyist: 'saf', skeptic: 'skp' } as const;
type Pov = keyof typeof POV_CODE;

/** A v2 run that could not be used, and why. */
class V2Unusable extends Error {
  constructor(readonly reason: FallbackReason, readonly detail: string) {
    super(`${reason}: ${detail}`);
  }
}

const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

// Runs are immutable, so the canonical.txt hash check is cached per (reader, docId, runId); current.json is re-read on every call.
const verifiedCanonical = new WeakMap<EvidenceReader, Map<string, string>>();

// A document with no v2 run is the normal case on a mixed corpus: one WARN per document per process, plus a counter. Every
// other fallback is a real fault and warns on every occurrence (TL p/35#280).
const warnedNoV2 = new Set<string>();
const fallbackCounts = new Map<FallbackReason, number>();

/** How many reads fell back, by reason, since the process started (or the last reset). For the retirement criterion. */
export function evidenceFallbackCounts(): Record<string, number> {
  return Object.fromEntries(fallbackCounts);
}

/** Test hook: forget cached canonical checks (one reader, or all counters and once-per-document memory when none is given). */
export function clearEvidenceCache(reader?: EvidenceReader): void {
  if (reader) verifiedCanonical.delete(reader);
  else {
    warnedNoV2.clear();
    fallbackCounts.clear();
  }
}

function parseJson<T>(text: string, what: string): T {
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new V2Unusable('unreadable_v2', `${what} is not valid JSON: ${(e as Error).message}`);
  }
}

/** `reader.readText` returns null for a file that does not exist; a THROWN error is an I/O failure (a degraded hosted read)
 *  and propagates: the old format is never served silently for a read that merely failed (dual-build rule, ServerStorage
 *  t/1428). Only null, or content that is present but unusable, falls back. */
async function readOrNull(reader: EvidenceReader, rel: string, _what: string): Promise<string | null> {
  return reader.readText(rel);
}

interface Manifest {
  run_id?: string;
  aborted?: unknown;
  finished_at?: string | null;
  canonical_sha256?: string;
  checks?: { passed?: boolean };
  enrich_current?: Record<string, string>;
  stance_shipped?: boolean;
  judge_rate?: number;
  audit?: { passed?: boolean };
}

interface ClaimRecord {
  claim_id: string;
  proposition: string;
  type?: EvidenceItem['type'];
  speech_act?: EvidenceItem['speechAct'];
  attribution?: Attribution;
  status: 'accepted' | 'unjudged' | 'unresolved' | 'rejected';
  evidence?: { segment_id: string; start: number | null; end: number | null; text_sha256: string }[];
}

interface StanceRow {
  claim_id: string;
  node_id: string;
  rank?: number;
  cosine: number;
  stance?: string;
}

/** Which claim statuses a screen may see for this run (amendment 2 B8.5). */
function servedStatuses(m: Manifest, includeRejected: boolean): Set<string> {
  const served = new Set<string>(['accepted']);
  const judgeRate = m.judge_rate ?? 1;
  if (judgeRate < 1 && m.audit?.passed === true) served.add('unjudged'); // a claim that passed the code checks, from an audited document
  if (includeRejected) ['unjudged', 'unresolved', 'rejected'].forEach((s) => served.add(s));
  return served;
}

function nodeLinksFor(rows: readonly StanceRow[], stanceShipped: boolean): NodeLink[] {
  return [...rows]
    .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))
    .flatMap((r): NodeLink[] => {
      const stance = r.stance as NodeLink['stance'] | 'none' | undefined;
      if (stanceShipped && stance && stance !== 'none') return [{ nodeId: r.node_id, kind: 'stance', stance, cosine: r.cosine }];
      return r.cosine >= RELATED_MIN_COSINE ? [{ nodeId: r.node_id, kind: 'related', cosine: r.cosine }] : [];
    });
}

async function readStance(reader: EvidenceReader, runDir: string, m: Manifest, docId: string, warn: (l: string) => void): Promise<Map<string, StanceRow[]>> {
  const file = m.enrich_current?.stance;
  const out = new Map<string, StanceRow[]>();
  if (!file) return out;
  try {
    // canonical: 'enrich/<name>' (what the pass code writes, TL t/1423#17); a bare '<name>' is also read (the fixture's form)
    const text = await reader.readText(`${runDir}/${file.startsWith('enrich/') ? file : `enrich/${file}`}`);
    if (text === null) throw new Error('file missing');
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      const r = JSON.parse(line) as StanceRow;
      out.set(r.claim_id, [...(out.get(r.claim_id) ?? []), r]);
    }
  } catch (e) {
    warn(`WARN documentEvidence: ${docId}: stance rows unreadable (${(e as Error).message}); the claims are returned without node links`);
    return new Map();
  }
  return out;
}

interface VerifiedRun { runId: string; runDir: string; manifest: Manifest; canonical: string; claims: ClaimRecord[] }

/** Resolve the document's current run and refuse it unless it is complete, checked and intact. Throws V2Unusable. */
async function loadRun(docId: string, reader: EvidenceReader, opts: EvidenceOptions): Promise<VerifiedRun> {
  const root = `claims/v2/${docId}`;
  const cur = await readOrNull(reader, `${root}/current.json`, 'current.json');
  if (cur === null) throw new V2Unusable('no_v2_run', 'no current.json');
  const runId = parseJson<{ run_id?: string }>(cur, 'current.json').run_id;
  if (!runId || typeof runId !== 'string') throw new V2Unusable('unreadable_v2', 'current.json names no run_id');
  const runDir = `${root}/runs/${runId}`;

  const mText = await readOrNull(reader, `${runDir}/manifest.json`, 'manifest.json');
  if (mText === null) throw new V2Unusable('unreadable_v2', `run ${runId} has no manifest.json`);
  const manifest = parseJson<Manifest>(mText, 'manifest.json');
  if (manifest.aborted) throw new V2Unusable('aborted_run', `run ${runId} aborted: ${typeof manifest.aborted === 'string' ? manifest.aborted : JSON.stringify(manifest.aborted)}`);
  if (!manifest.finished_at) throw new V2Unusable('aborted_run', `run ${runId} has no finished_at`);
  if (manifest.checks?.passed !== true) throw new V2Unusable('checks_failed', `run ${runId} manifest.checks.passed is ${String(manifest.checks?.passed)}`);

  // The one resolver (canonicalPath.ts, t/2037): the sources layout first when a sources reader is given, then the old data path with a WARN.
  const found = await readCanonicalText({
    docId, runId, warn: opts.warn,
    readSources: opts.sourcesReader ? (rel) => readOrNull(opts.sourcesReader as EvidenceReader, rel, 'canonical.txt') : null,
    readData: (rel) => readOrNull(reader, rel, 'canonical.txt'),
  });
  if (found === null) throw new V2Unusable('unreadable_v2', `run ${runId} has no canonical.txt`);
  const canonical = found.text;
  checkCanonical(reader, docId, runId, manifest, canonical);

  const claimsText = await readOrNull(reader, `${runDir}/claims.jsonl`, 'claims.jsonl');
  if (claimsText === null) throw new V2Unusable('unreadable_v2', `run ${runId} has no claims.jsonl`);
  const claims = claimsText.split('\n').filter((l) => l.trim() !== '').map((l, i) => parseJson<ClaimRecord>(l, `claims.jsonl line ${i + 1}`));
  return { runId, runDir, manifest, canonical, claims };
}

/** The canonical.txt hash check, cached per (reader, doc, run): runs are immutable. */
function checkCanonical(reader: EvidenceReader, docId: string, runId: string, m: Manifest, canonical: string): void {
  const perReader = verifiedCanonical.get(reader) ?? new Map<string, string>();
  verifiedCanonical.set(reader, perReader);
  const key = `${docId}|${runId}`;
  if (m.canonical_sha256 !== undefined && perReader.get(key) === m.canonical_sha256) return;
  if (sha256(canonical) !== m.canonical_sha256) throw new V2Unusable('canonical_mismatch', `run ${runId} canonical.txt hash differs from manifest.canonical_sha256`);
  perReader.set(key, m.canonical_sha256 as string);
}

function claimItem(c: ClaimRecord, canonical: string, links: readonly StanceRow[], stanceShipped: boolean): EvidenceItem {
  const spans: EvidenceSpan[] = (c.evidence ?? [])
    .filter((e) => e.start !== null && e.end !== null)
    .map((e): EvidenceSpan => {
      const start = e.start as number;
      const end = e.end as number;
      const displayEnd = displayEndOf(canonical, start, end); // t/1778: read-time only, the stored start/end/text are untouched
      return { segmentId: e.segment_id, start, end, text: canonical.substring(start, end), textSha256: e.text_sha256, displayEnd, displayText: canonical.substring(start, displayEnd) };
    });
  const [best, ...others] = nodeLinksFor(links, stanceShipped);
  const item: EvidenceItem = { id: c.claim_id, kind: 'claim', text: c.proposition, status: c.status as EvidenceStatus, spans, nodeLink: best ?? null, otherNodeLinks: others };
  if (c.attribution) item.attribution = c.attribution;
  if (c.type) item.type = c.type;
  if (c.speech_act) item.speechAct = c.speech_act;
  return item;
}

async function readV2(docId: string, reader: EvidenceReader, opts: EvidenceOptions, warn: (l: string) => void): Promise<DocumentEvidence> {
  const run = await loadRun(docId, reader, opts);
  const served = servedStatuses(run.manifest, opts.includeRejected === true);
  const stanceShipped = run.manifest.stance_shipped === true;
  const stance = await readStance(reader, run.runDir, run.manifest, docId, warn);
  const items = run.claims.filter((c) => served.has(c.status)).map((c) => claimItem(c, run.canonical, stance.get(c.claim_id) ?? [], stanceShipped));
  return { docId, format: 'claims', runId: run.runId, stanceShipped, items };
}

// ── legacy ──

interface LegacyKeyPoint {
  point?: string;
  verbatim?: string | string[] | null;
  excerpt_context?: string | null;
  taxonomy_node_id?: string | null;
  category?: string;
  stance?: string;
  extraction_confidence?: number;
}
interface LegacyFactualClaim {
  claim?: string;
  claim_label?: string;
  doc_position?: string;
  linked_taxonomy_nodes?: string[] | null;
  extraction_confidence?: number;
}
interface LegacySummary {
  taxonomy_version?: string;
  generated_at?: string;
  pov_summaries?: Partial<Record<Pov, { key_points?: LegacyKeyPoint[] }>>;
  factual_claims?: LegacyFactualClaim[];
}

const legacyLink = (nodeId: string): NodeLink => ({ nodeId, kind: 'related', cosine: null });

function legacyItems(docId: string, s: LegacySummary): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  for (const pov of Object.keys(POV_CODE) as Pov[]) {
    (s.pov_summaries?.[pov]?.key_points ?? []).forEach((kp, n) => {
      if (!kp.point) return;
      items.push({
        id: `${docId}#${POV_CODE[pov]}-kp-${n}`,
        kind: 'key_point',
        text: kp.point,
        status: 'legacy',
        spans: [],
        legacyPassage: { verbatim: kp.verbatim ?? null, excerptContext: kp.excerpt_context ?? null },
        nodeLink: kp.taxonomy_node_id ? legacyLink(kp.taxonomy_node_id) : null,
        otherNodeLinks: [],
        legacy: { pov, category: kp.category, stance: kp.stance, extractionConfidence: kp.extraction_confidence },
      });
    });
  }
  (s.factual_claims ?? []).forEach((fc, n) => {
    if (!fc.claim) return;
    const [first, ...rest] = (fc.linked_taxonomy_nodes ?? []).map(legacyLink);
    items.push({ id: `${docId}#fc-${n}`, kind: 'factual_claim', text: fc.claim, status: 'legacy', spans: [], nodeLink: first ?? null, otherNodeLinks: rest, legacy: { claimLabel: fc.claim_label, docPosition: fc.doc_position, extractionConfidence: fc.extraction_confidence } });
  });
  return items;
}

async function readLegacy(docId: string, reader: EvidenceReader, fallback: DocumentEvidence['fallback'], warn: (l: string) => void): Promise<DocumentEvidence> {
  const none = (detail: string): DocumentEvidence => {
    warn(`WARN documentEvidence: ${docId}: no evidence in either format (${detail})`);
    return { docId, format: 'legacy', stanceShipped: false, items: [], fallback: { reason: 'no_evidence', detail: fallback ? `${detail}; v2 was not used (${fallback.reason}: ${fallback.detail ?? ''})` : detail } };
  };
  const text = await reader.readText(`summaries/${docId}.json`); // an I/O failure propagates, as for v2
  if (text === null) return none('no summary');
  let s: LegacySummary;
  try {
    s = JSON.parse(text) as LegacySummary;
  } catch (e) {
    return none(`summary is not valid JSON: ${(e as Error).message}`);
  }
  const out: DocumentEvidence = { docId, format: 'legacy', stanceShipped: false, items: legacyItems(docId, s) };
  if (s.taxonomy_version || s.generated_at) out.summaryVersion = [s.taxonomy_version, s.generated_at].filter(Boolean).join('@');
  if (fallback) out.fallback = fallback;
  return out;
}

/** The one read: v2 when the document's current run is complete, checked and intact, otherwise legacy; never both. */
export async function getDocumentEvidence(docId: string, reader: EvidenceReader, opts: EvidenceOptions = {}): Promise<DocumentEvidence> {
  const warn = opts.warn ?? ((l: string) => console.warn(l));
  if (!DOC_ID.test(docId)) {
    throw new ActionableError({
      goal: 'Read document evidence',
      problem: `docId "${docId}" does not match ^[A-Za-z0-9._-]+$`,
      location: 'documentEvidence.getDocumentEvidence',
      nextSteps: ['Pass the canonical document id', 'Do not pass a path'],
    });
  }
  let fallback: DocumentEvidence['fallback'];
  try {
    return await readV2(docId, reader, opts, warn);
  } catch (e) {
    if (!(e instanceof V2Unusable)) throw e;
    fallback = { reason: e.reason, detail: e.detail };
    fallbackCounts.set(e.reason, (fallbackCounts.get(e.reason) ?? 0) + 1);
    if (e.reason !== 'no_v2_run' || !warnedNoV2.has(docId)) {
      warnedNoV2.add(docId);
      warn(`WARN documentEvidence: ${docId}: v2 not used (${e.reason}): ${e.detail}; serving the old format`);
    }
  }
  return readLegacy(docId, reader, fallback, warn);
}
