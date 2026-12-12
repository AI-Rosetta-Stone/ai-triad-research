// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { clearEvidenceCache, evidenceFallbackCounts, getDocumentEvidence } from './documentEvidence.js';
import type { EvidenceReader } from './documentEvidenceTypes.js';

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** An in-memory data root. A path mapped to an Error throws when read. */
function memReader(files: Record<string, string | Error>): EvidenceReader & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    async readText(p: string): Promise<string | null> {
      reads.push(p);
      const v = files[p];
      if (v === undefined) return null;
      if (v instanceof Error) throw v;
      return v;
    },
  };
}

const CANON = 'Alpha beta gamma. Delta epsilon zeta. Eta theta iota.';
const jsonl = (rows: object[]): string => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

interface V2Opts { manifest?: object; claims?: object[]; stance?: object[]; canon?: string }

/** A complete v2 document: current.json, a run with manifest, canonical.txt, claims.jsonl and a stance file. */
function v2Files(doc: string, o: V2Opts = {}): Record<string, string> {
  const run = 'run-1';
  const dir = `claims/v2/${doc}/runs/${run}`;
  const claims = o.claims ?? [
    { claim_id: `${doc}@0-17#0`, proposition: 'Alpha beta gamma.', type: 'empirical', speech_act: 'assertion', attribution: 'document', status: 'accepted', evidence: [{ segment_id: 's1', start: 0, end: 17, text_sha256: 'h1' }] },
    { claim_id: `${doc}@18-37#0`, proposition: 'Delta epsilon zeta.', type: 'normative', speech_act: 'assertion', attribution: 'reported_disputed', status: 'unjudged', evidence: [{ segment_id: 's2', start: 18, end: 37, text_sha256: 'h2' }] },
    { claim_id: `${doc}@38-54#0`, proposition: 'Eta theta iota.', status: 'rejected', evidence: [{ segment_id: 's3', start: 38, end: 54, text_sha256: 'h3' }] },
  ];
  const manifest = o.manifest ?? { run_id: run, canonical_sha256: sha(o.canon ?? CANON), finished_at: '2026-12-06T12:00:00Z', aborted: null, checks: { passed: true }, enrich_current: { stance: 'stance.abc123def456.jsonl' }, stance_shipped: true, judge_rate: 0.1, audit: { passed: true } };
  return {
    [`claims/v2/${doc}/current.json`]: JSON.stringify({ run_id: run }),
    [`${dir}/manifest.json`]: JSON.stringify(manifest),
    [`${dir}/canonical.txt`]: o.canon ?? CANON,
    [`${dir}/claims.jsonl`]: jsonl(claims),
    [`${dir}/enrich/stance.abc123def456.jsonl`]: jsonl(o.stance ?? [
      { claim_id: `${doc}@0-17#0`, node_id: 'acc-beliefs-001', rank: 1, cosine: 0.71, stance: 'supports' },
      { claim_id: `${doc}@0-17#0`, node_id: 'saf-beliefs-002', rank: 2, cosine: 0.52, stance: 'none' },
      { claim_id: `${doc}@0-17#0`, node_id: 'skp-beliefs-003', rank: 3, cosine: 0.31, stance: 'none' },
    ]),
  };
}

const legacySummary = {
  taxonomy_version: 'tv9',
  generated_at: '2026-05-01T00:00:00Z',
  pov_summaries: {
    accelerationist: { key_points: [{ point: 'Speed matters.', verbatim: 'Go fast.', excerpt_context: 'Section 2', taxonomy_node_id: 'acc-beliefs-001', category: 'Beliefs', stance: 'neutral', extraction_confidence: 0.9 }] },
    safetyist: { key_points: [{ point: 'Risks are real.', verbatim: ['Risk one.', 'Risk two.'] }] },
  },
  factual_claims: [{ claim: 'A fact.', claim_label: 'A', doc_position: 'supports', linked_taxonomy_nodes: ['skp-beliefs-003', 'acc-beliefs-001'] }],
};

describe('getDocumentEvidence: a v2 document (t/1424)', () => {
  it('returns claims with spans cut from canonical.txt, attribution, status and the run id', async () => {
    const r = await getDocumentEvidence('doc-a', memReader(v2Files('doc-a')), { warn: vi.fn() });
    expect(r).toMatchObject({ docId: 'doc-a', format: 'claims', runId: 'run-1', stanceShipped: true });
    expect(r.fallback).toBeUndefined();
    const first = r.items[0];
    expect(first).toMatchObject({ id: 'doc-a@0-17#0', kind: 'claim', text: 'Alpha beta gamma.', status: 'accepted', attribution: 'document', type: 'empirical', speechAct: 'assertion' });
    expect(first.spans).toEqual([{ segmentId: 's1', start: 0, end: 17, text: 'Alpha beta gamma.', textSha256: 'h1', displayEnd: 17, displayText: 'Alpha beta gamma.' }]); // already at a terminal: display = stored
    expect(first.legacyPassage).toBeUndefined();
  });

  it('adds a display span for a stored span that ends mid-sentence, and leaves the stored span exactly as it was (t/1778)', async () => {
    const canon = ['Intro line.', '', 'The committee considered the proposal and voted to adopt it. Then it adjourned.', '', '- compute thresholds', '- evaluations', '', 'Next paragraph here.'].join('\n');
    const mid = canon.indexOf('The committee');
    const midEnd = mid + 'The committee considered'.length;
    const listStart = canon.indexOf('- compute');
    const listEnd = listStart + '- compute thresholds'.length;
    const claims = [
      { claim_id: 'd@a#0', proposition: 'p1', status: 'accepted', evidence: [{ segment_id: 's1', start: mid, end: midEnd, text_sha256: 'h' }] },
      { claim_id: 'd@b#0', proposition: 'p2', status: 'accepted', evidence: [{ segment_id: 's2', start: listStart, end: listEnd, text_sha256: 'h' }] },
    ];
    const r = await getDocumentEvidence('doc-a', memReader(v2Files('doc-a', { canon, claims })), { warn: vi.fn() });
    const [a, b] = r.items.map((i) => i.spans[0]);
    expect(a).toMatchObject({ start: mid, end: midEnd, text: 'The committee considered' }); // stored, unchanged
    expect(a.displayEnd).toBe(canon.indexOf('adopt it.') + 'adopt it.'.length);
    expect(a.displayText).toBe('The committee considered the proposal and voted to adopt it.');
    expect(b).toMatchObject({ start: listStart, end: listEnd, text: '- compute thresholds' });
    expect(b.displayText).toBe('- compute thresholds\n- evaluations'); // the paragraph break, not the next paragraph
    for (const sp of [a, b]) expect(sp.displayText).toBe(canon.substring(sp.start, sp.displayEnd as number));
  });

  it('serves an unjudged claim from an audited document, never a rejected one, unless includeRejected', async () => {
    const reader = memReader(v2Files('doc-a'));
    const def = await getDocumentEvidence('doc-a', reader, { warn: vi.fn() });
    expect(def.items.map((i) => i.status)).toEqual(['accepted', 'unjudged']);
    const diag = await getDocumentEvidence('doc-a', reader, { includeRejected: true, warn: vi.fn() });
    expect(diag.items.map((i) => i.status)).toEqual(['accepted', 'unjudged', 'rejected']);
  });

  it('does not serve unjudged claims when the audit did not pass or judge_rate is 1', async () => {
    const base = { run_id: 'run-1', canonical_sha256: sha(CANON), finished_at: 'x', aborted: null, checks: { passed: true }, enrich_current: {}, stance_shipped: false };
    for (const m of [{ ...base, judge_rate: 0.1, audit: { passed: false } }, { ...base, judge_rate: 1 }, { ...base }]) {
      const r = await getDocumentEvidence('doc-a', memReader(v2Files('doc-a', { manifest: m })), { warn: vi.fn() });
      expect(r.items.map((i) => i.status)).toEqual(['accepted']);
    }
  });

  it('node links: kind stance only when the pass shipped, else related at cosine >= 0.45; below that, none', async () => {
    const shipped = await getDocumentEvidence('doc-a', memReader(v2Files('doc-a')), { warn: vi.fn() });
    expect(shipped.items[0].nodeLink).toEqual({ nodeId: 'acc-beliefs-001', kind: 'stance', stance: 'supports', cosine: 0.71 });
    expect(shipped.items[0].otherNodeLinks).toEqual([{ nodeId: 'saf-beliefs-002', kind: 'related', cosine: 0.52 }]); // stance 'none' -> related; 0.31 dropped
    const notShipped = v2Files('doc-a');
    notShipped['claims/v2/doc-a/runs/run-1/manifest.json'] = JSON.stringify({ run_id: 'run-1', canonical_sha256: sha(CANON), finished_at: 'x', aborted: null, checks: { passed: true }, enrich_current: { stance: 'stance.abc123def456.jsonl' }, stance_shipped: false, judge_rate: 1 });
    const r = await getDocumentEvidence('doc-a', memReader(notShipped), { warn: vi.fn() });
    expect(r.stanceShipped).toBe(false);
    expect(r.items[0].nodeLink).toEqual({ nodeId: 'acc-beliefs-001', kind: 'related', cosine: 0.71 });
    expect(r.items[0].nodeLink?.stance).toBeUndefined();
  });

  it("reads the stance file named 'enrich/<name>' (what the pass writes) as well as the bare '<name>'", async () => {
    for (const named of ['enrich/stance.abc123def456.jsonl', 'stance.abc123def456.jsonl']) {
      const files = v2Files('doc-a');
      const mKey = 'claims/v2/doc-a/runs/run-1/manifest.json';
      files[mKey] = JSON.stringify({ ...JSON.parse(files[mKey]), enrich_current: { stance: named } });
      const warn = vi.fn();
      const r = await getDocumentEvidence('doc-a', memReader(files), { warn });
      expect(r.items[0].nodeLink).toMatchObject({ nodeId: 'acc-beliefs-001' });
      expect(warn).not.toHaveBeenCalled();
    }
  });

  it('an unreadable stance file returns the claims without links and warns', async () => {
    const files = v2Files('doc-a');
    delete files['claims/v2/doc-a/runs/run-1/enrich/stance.abc123def456.jsonl'];
    const warn = vi.fn();
    const r = await getDocumentEvidence('doc-a', memReader(files), { warn });
    expect(r.format).toBe('claims');
    expect(r.items[0].nodeLink).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('stance rows unreadable'));
  });

  it('a claim whose span is unplaced (null offsets) keeps no span for it', async () => {
    const claims = [{ claim_id: 'doc-a@x#0', proposition: 'P', status: 'accepted', evidence: [{ segment_id: 's9', start: null, end: null, text_sha256: 'h' }] }];
    const r = await getDocumentEvidence('doc-a', memReader(v2Files('doc-a', { claims })), { warn: vi.fn() });
    expect(r.items[0].spans).toEqual([]);
  });
});

describe('getDocumentEvidence: canonical.txt from the sources layout (t/2037)', () => {
  it('reads canonical.txt through the sources reader when one is given, with no WARN, and does not touch the data copy', async () => {
    const files = v2Files('doc-a');
    const dataCanon = 'claims/v2/doc-a/runs/run-1/canonical.txt';
    delete files[dataCanon]; // present only in the sources layout
    const data = memReader(files);
    const sources = memReader({ 'doc-a/derived/run-1/canonical.txt': CANON });
    const warn = vi.fn();
    const r = await getDocumentEvidence('doc-a', data, { warn, sourcesReader: sources });
    expect(r.format).toBe('claims');
    expect(r.items[0].spans[0].text).toBe('Alpha beta gamma.');
    expect(sources.reads).toEqual(['doc-a/derived/run-1/canonical.txt']);
    expect(data.reads).not.toContain(dataCanon);
    expect(warn).not.toHaveBeenCalled();
  });
  it('without the sources file the data copy is used, with a WARN naming both paths', async () => {
    const warn = vi.fn();
    const r = await getDocumentEvidence('doc-a', memReader(v2Files('doc-a')), { warn, sourcesReader: memReader({}) });
    expect(r.format).toBe('claims');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('doc-a/derived/run-1/canonical.txt');
  });
});

describe('getDocumentEvidence: a legacy document', () => {
  it('maps key points and factual claims, with stable ids, passages and node links', async () => {
    const r = await getDocumentEvidence('doc-b', memReader({ 'summaries/doc-b.json': JSON.stringify(legacySummary) }), { warn: vi.fn() });
    expect(r).toMatchObject({ docId: 'doc-b', format: 'legacy', stanceShipped: false, summaryVersion: 'tv9@2026-05-01T00:00:00Z' });
    expect(r.runId).toBeUndefined();
    expect(r.items.map((i) => i.id)).toEqual(['doc-b#acc-kp-0', 'doc-b#saf-kp-0', 'doc-b#fc-0']);
    const [kp, kp2, fc] = r.items;
    expect(kp).toMatchObject({ kind: 'key_point', status: 'legacy', text: 'Speed matters.', spans: [], legacyPassage: { verbatim: 'Go fast.', excerptContext: 'Section 2' }, nodeLink: { nodeId: 'acc-beliefs-001', kind: 'related', cosine: null }, legacy: { pov: 'accelerationist', category: 'Beliefs', stance: 'neutral', extractionConfidence: 0.9 } });
    expect(kp2.legacyPassage).toEqual({ verbatim: ['Risk one.', 'Risk two.'], excerptContext: null });
    expect(kp2.nodeLink).toBeNull();
    expect(fc).toMatchObject({ kind: 'factual_claim', nodeLink: { nodeId: 'skp-beliefs-003' }, otherNodeLinks: [{ nodeId: 'acc-beliefs-001', cosine: null }], legacy: { claimLabel: 'A', docPosition: 'supports' } });
    expect(r.fallback).toEqual({ reason: 'no_v2_run', detail: 'no current.json' }); // legacy-only: v2 was looked for and not there
  });

  it('a document with both formats returns claims only, never merged', async () => {
    const files = { ...v2Files('doc-c'), 'summaries/doc-c.json': JSON.stringify(legacySummary) };
    const reader = memReader(files);
    const r = await getDocumentEvidence('doc-c', reader, { warn: vi.fn() });
    expect(r.format).toBe('claims');
    expect(r.items.every((i) => i.kind === 'claim')).toBe(true);
    expect(reader.reads).not.toContain('summaries/doc-c.json');
  });
});

describe('getDocumentEvidence: falling back to legacy with a WARN naming the document and the reason', () => {
  const withLegacy = (doc: string, files: Record<string, string>) => ({ ...files, [`summaries/${doc}.json`]: JSON.stringify(legacySummary) });
  const run = async (files: Record<string, string | Error>) => {
    const warn = vi.fn();
    const r = await getDocumentEvidence('doc-d', memReader(files), { warn });
    return { r, warn };
  };

  it('no v2 run at all', async () => {
    const { r, warn } = await run(withLegacy('doc-d', {}));
    expect(r).toMatchObject({ format: 'legacy', fallback: { reason: 'no_v2_run' } });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/doc-d.*no_v2_run/));
  });

  it('an aborted run', async () => {
    const f = v2Files('doc-d', { manifest: { run_id: 'run-1', canonical_sha256: sha(CANON), finished_at: null, aborted: 'cap reached', checks: { passed: true } } });
    const { r, warn } = await run(withLegacy('doc-d', f));
    expect(r).toMatchObject({ format: 'legacy', fallback: { reason: 'aborted_run' } });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/doc-d.*aborted_run/));
  });

  it('a run that did not pass its checks, or whose manifest lacks checks.passed', async () => {
    for (const checks of [{ passed: false }, undefined]) {
      const f = v2Files('doc-d', { manifest: { run_id: 'run-1', canonical_sha256: sha(CANON), finished_at: 'x', aborted: null, checks } });
      expect((await run(withLegacy('doc-d', f))).r.fallback?.reason).toBe('checks_failed');
    }
  });

  it('a corrupt current.json', async () => {
    const f = { ...v2Files('doc-d'), 'claims/v2/doc-d/current.json': '{not json' };
    const { r, warn } = await run(withLegacy('doc-d', f));
    expect(r).toMatchObject({ format: 'legacy', fallback: { reason: 'unreadable_v2' } });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/doc-d.*unreadable_v2/));
  });

  it('a current.json that names no run, a missing manifest, a missing claims file, a corrupt claims line', async () => {
    const base = v2Files('doc-d');
    const cases: Record<string, string>[] = [
      { ...base, 'claims/v2/doc-d/current.json': '{}' },
      Object.fromEntries(Object.entries(base).filter(([k]) => !k.endsWith('manifest.json'))),
      Object.fromEntries(Object.entries(base).filter(([k]) => !k.endsWith('claims.jsonl'))),
      { ...base, 'claims/v2/doc-d/runs/run-1/claims.jsonl': 'not json\n' },
    ];
    for (const f of cases) expect((await run(withLegacy('doc-d', f))).r.fallback?.reason).toBe('unreadable_v2');
  });

  it('a canonical.txt that no longer matches its hash', async () => {
    const f = { ...v2Files('doc-d'), 'claims/v2/doc-d/runs/run-1/canonical.txt': `${CANON} tampered` };
    expect((await run(withLegacy('doc-d', f))).r.fallback?.reason).toBe('canonical_mismatch');
  });

  it('an I/O error reading a v2 or legacy file propagates; it never falls back to the old format silently', async () => {
    const f: Record<string, string | Error> = { ...v2Files('doc-d'), 'claims/v2/doc-d/runs/run-1/claims.jsonl': new Error('EIO'), 'summaries/doc-d.json': JSON.stringify(legacySummary) };
    await expect(getDocumentEvidence('doc-d', memReader(f), { warn: vi.fn() })).rejects.toThrow('EIO');
    await expect(getDocumentEvidence('doc-e', memReader({ 'summaries/doc-e.json': new Error('EBUSY') }), { warn: vi.fn() })).rejects.toThrow('EBUSY');
    await expect(getDocumentEvidence('doc-f', memReader({ 'claims/v2/doc-f/current.json': new Error('timeout') }), { warn: vi.fn() })).rejects.toThrow('timeout');
  });

  it('neither format: an empty legacy result with reason no_evidence, and a corrupt summary the same', async () => {
    const none = await run({});
    expect(none.r).toMatchObject({ format: 'legacy', items: [], fallback: { reason: 'no_evidence' } });
    expect(none.warn).toHaveBeenCalledWith(expect.stringMatching(/doc-d.*no evidence in either format/));
    const bad = await run({ 'summaries/doc-d.json': '{oops' });
    expect(bad.r).toMatchObject({ items: [], fallback: { reason: 'no_evidence' } });
  });
});

describe('WARN volume (TL p/35#280)', () => {
  it('no_v2_run warns once per document per process and is counted every time; real faults warn every time', async () => {
    clearEvidenceCache();
    const warn = vi.fn();
    const legacy = { 'summaries/doc-x.json': JSON.stringify(legacySummary) };
    for (let i = 0; i < 3; i++) await getDocumentEvidence('doc-x', memReader(legacy), { warn });
    await getDocumentEvidence('doc-y', memReader({ 'summaries/doc-y.json': JSON.stringify(legacySummary) }), { warn });
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('no_v2_run')).map((c) => String(c[0]).split(':')[1].trim())).toEqual(['doc-x', 'doc-y']);
    expect(evidenceFallbackCounts().no_v2_run).toBe(4);

    const bad = { ...v2Files('doc-z'), 'claims/v2/doc-z/current.json': '{not json', 'summaries/doc-z.json': JSON.stringify(legacySummary) };
    const warn2 = vi.fn();
    for (let i = 0; i < 2; i++) await getDocumentEvidence('doc-z', memReader(bad), { warn: warn2 });
    expect(warn2).toHaveBeenCalledTimes(2);
    expect(evidenceFallbackCounts().unreadable_v2).toBe(2);
  });
});

describe('getDocumentEvidence: input and caching', () => {
  it('refuses a docId that is not a plain id', async () => {
    for (const bad of ['', '../x', 'a/b', 'a b', 'a#b', 'doc@1']) {
      await expect(getDocumentEvidence(bad, memReader({}), { warn: vi.fn() })).rejects.toThrow(/does not match/);
    }
  });

  it('re-reads current.json on every call, and checks the canonical hash once per (reader, doc, run)', async () => {
    const files = v2Files('doc-a');
    const reader = memReader(files);
    clearEvidenceCache(reader);
    await getDocumentEvidence('doc-a', reader, { warn: vi.fn() });
    await getDocumentEvidence('doc-a', reader, { warn: vi.fn() });
    expect(reader.reads.filter((p) => p.endsWith('current.json'))).toHaveLength(2);
    // The hash is computed only on the first call: tamper the file after it and the second call, same run, still passes.
    files['claims/v2/doc-a/runs/run-1/canonical.txt'] = 'changed after the first check';
    const again = await getDocumentEvidence('doc-a', reader, { warn: vi.fn() });
    expect(again.format).toBe('claims');
    // A new run id is a new check: current.json moving to run-2 (with a bad canonical) falls back.
    files['claims/v2/doc-a/current.json'] = JSON.stringify({ run_id: 'run-2' });
    Object.assign(files, Object.fromEntries(Object.entries(v2Files('doc-a')).filter(([k]) => k.includes('run-1')).map(([k, v]) => [k.replace('run-1', 'run-2'), v])));
    files['claims/v2/doc-a/runs/run-2/canonical.txt'] = 'bad';
    const moved = await getDocumentEvidence('doc-a', reader, { warn: vi.fn() });
    expect(moved.format).toBe('legacy');
    expect(moved.fallback?.detail).toContain('canonical_mismatch'); // no legacy file here, so the reason is no_evidence and names why v2 was not used
  });
});
