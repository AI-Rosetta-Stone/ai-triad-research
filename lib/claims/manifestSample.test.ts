// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1468: PowerShell's manifest writer sample (tests/fixtures/claims-v2/manifest.sample.json, copied here) must load as a
// usable v2 run with documentEvidence.ts. The sample's canonical_sha256 is the hash of text that is not shipped with it, so
// the test supplies its own canonical text and sets that hash; every OTHER field is the writer's, as written.

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { clearEvidenceCache, getDocumentEvidence } from './documentEvidence';

const sample = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'manifest.sample.json'), 'utf8')) as Record<string, unknown> & { run_id: string; doc_id: string; enrich_current: { stance: string } };
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const CANON = 'Alpha beta gamma. Delta epsilon zeta.';

function files(manifest: Record<string, unknown>): Record<string, string> {
  const dir = `claims/v2/${sample.doc_id}/runs/${sample.run_id}`;
  const claim = { claim_id: `${sample.doc_id}@0-17#0`, proposition: 'Alpha beta gamma.', status: 'accepted', evidence: [{ segment_id: 's1', start: 0, end: 17, text_sha256: 'h' }] };
  return {
    [`claims/v2/${sample.doc_id}/current.json`]: JSON.stringify({ run_id: sample.run_id }),
    [`${dir}/manifest.json`]: JSON.stringify(manifest),
    [`${dir}/canonical.txt`]: CANON,
    [`${dir}/claims.jsonl`]: `${JSON.stringify(claim)}\n`,
    [`${dir}/enrich/${sample.enrich_current.stance.replace(/^enrich\//, '')}`]: `${JSON.stringify({ claim_id: claim.claim_id, node_id: 'acc-beliefs-001', rank: 1, cosine: 0.7, stance: 'supports' })}\n`,
  };
}
const reader = (f: Record<string, string>) => ({ readText: async (p: string) => f[p] ?? null });

describe("PowerShell's manifest.sample.json against documentEvidence", () => {
  it('loads as a v2 run: format claims, the claim served, node link read from the stance file the manifest names', async () => {
    clearEvidenceCache();
    const warn = vi.fn();
    const r = await getDocumentEvidence(sample.doc_id, reader(files({ ...sample, canonical_sha256: sha(CANON) })), { warn });
    expect(r.format).toBe('claims');
    expect(r.runId).toBe(sample.run_id);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].nodeLink).toMatchObject({ nodeId: 'acc-beliefs-001' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('the sample carries every manifest field the reader keys on, with the types it expects', () => {
    expect(sample.aborted).toBeNull();
    expect(typeof sample.finished_at).toBe('string');
    expect((sample.checks as { passed: boolean }).passed).toBe(true);
    expect(typeof sample.canonical_sha256).toBe('string');
    expect(typeof sample.enrich_current.stance).toBe('string');
    expect(typeof sample.stance_shipped).toBe('boolean');
    expect(typeof sample.judge_rate).toBe('number');
    expect((sample.audit as { passed: boolean }).passed).toBe(true);
  });

  it('the sample as shipped (its own canonical hash) is refused for a different canonical text, so the hash check bites', async () => {
    clearEvidenceCache();
    const warn = vi.fn();
    const r = await getDocumentEvidence(sample.doc_id, reader(files(sample)), { warn });
    expect(r.format).toBe('legacy');
    expect(r.fallback?.detail).toContain('canonical_mismatch'); // no legacy summary either, so the v2 reason rides in the detail
  });
});
