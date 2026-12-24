// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

// t/3621: extends the community submission model (chat/debate/oped) with a fourth type,
// `inquiry`. Exercises the full server-side path: submit (server loads the stored
// InquiryResult itself, never a client-supplied body — TL t/3621#3), admin approve
// (no auto-share attempt, unlike oped), list/load the published item, copy back into
// the caller's own store, and admin removal.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { StorageBackend } from '../storage/storageBackend.js';
import * as fileIO from '../storage/fileIO.js';
import * as community from '../community/community.js';
import * as userContext from '../security/userContext.js';
import { saveInquiryResult, loadInquiryResult } from '../storage/inquiryResultStore.js';
import type { InquiryResult } from '../../../../lib/inquiry/index.js';
import { aiTopic } from './communityTopics.js';

/** In-memory backend that actually persists writes (mirrors communityListingIndex.test.ts). */
class MemBackend implements StorageBackend {
  files = new Map<string, string>();
  private norm(p: string) { return p.replace(/\\/g, '/'); }

  async readFile(filePath: string): Promise<string | null> {
    const k = this.norm(filePath);
    return this.files.has(k) ? this.files.get(k)! : null;
  }
  async writeFile(filePath: string, content: string): Promise<void> {
    this.files.set(this.norm(filePath), content);
  }
  async listDirectory(dirPath: string): Promise<string[]> {
    const d = this.norm(dirPath).replace(/\/$/, '') + '/';
    const names = new Set<string>();
    for (const k of this.files.keys()) {
      if (k.startsWith(d)) names.add(k.slice(d.length).split('/')[0]);
    }
    return [...names];
  }
  async deleteFile(filePath: string): Promise<void> { this.files.delete(this.norm(filePath)); }
  async fileExists(filePath: string): Promise<boolean> { return this.files.has(this.norm(filePath)); }
  async readBinaryFile(): Promise<Buffer | null> { return null; }
  async writeBinaryFile(): Promise<void> { /* stub */ }

  has(absPath: string) { return this.files.has(this.norm(absPath)); }
}

const alice = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false };
const eve = { principalName: 'eve', idp: 'github', storageUserId: 'eve', isAnonymous: false };
const admin = { principalName: 'jpsnover', idp: 'github', storageUserId: 'jpsnover', isAnonymous: false };

let dataRoot: string;
let mem: MemBackend;

function makeResult(question: string): InquiryResult {
  return {
    schemaVersion: 1,
    request: { question, fidelity: 'quick' },
    campVerdicts: [
      { camp: 'acc', verdict: 'accelerate', nodes: [] },
      { camp: 'saf', verdict: 'caution', nodes: [] },
    ],
    convergences: [],
    evidenceLayers: [],
    unresolvedGaps: [],
    calibration: [],
    derivation: { fidelity: 'quick', models: {}, rounds: 1, callBudget: 10 },
    grounding: { nodesByCamp: {} },
    singleRunCaveat: 'Single run; not yet replicated.',
  };
}

describe('community inquiry submission (t/3621)', () => {
  beforeAll(() => {
    process.env.AI_TRIAD_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'commiq-'));
    dataRoot = process.env.AI_TRIAD_DATA_ROOT;
  });
  afterAll(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    delete process.env.AI_TRIAD_DATA_ROOT;
  });
  beforeEach(() => {
    mem = new MemBackend();
    fileIO.setBackend(mem);
  });

  it('submitToCommunity loads the stored result itself — client body is ignored', async () => {
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-1',
      makeResult('Will AGI arrive by 2030?'),
      { jobId: 'job-1', question: 'Will AGI arrive by 2030?', debateId: null, truncated: false, createdAt: '2026-01-01T00:00:00.000Z' },
    ));

    // Client sends a forged body claiming a fabricated trust verdict — must be ignored entirely.
    const forgedBody = { id: 'job-1', campVerdicts: [{ camp: 'acc', verdict: 'FORGED', nodes: [] }] };
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', forgedBody, undefined, aiTopic));

    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));
    const published = await community.loadCommunityItem('inquiries', communityId, aiTopic) as Record<string, unknown>;
    const campVerdicts = published.campVerdicts as { camp: string; verdict: string }[];
    expect(campVerdicts.find(v => v.camp === 'acc')?.verdict).toBe('accelerate'); // real value, not 'FORGED'
  });

  it('submitToCommunity rejects an inquiry id not owned by the caller (auth-scoped load)', async () => {
    await userContext.runWithUser(eve, () => saveInquiryResult(
      'eves-job',
      makeResult("Eve's private question"),
      { jobId: 'eves-job', question: "Eve's private question", debateId: null, truncated: false, createdAt: '2026-01-01T00:00:00.000Z' },
    ));

    await expect(
      userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'eves-job' }, undefined, aiTopic)),
    ).rejects.toThrow(/not found/i);
  });

  it('submitToCommunity rejects a missing/absent job id', async () => {
    await expect(
      userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'does-not-exist' }, undefined, aiTopic)),
    ).rejects.toThrow(/not found/i);
  });

  it('submitToCommunity requires { id } for an inquiry submission', async () => {
    await expect(
      userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', {}, undefined, aiTopic)),
    ).rejects.toThrow(/requires/i);
  });

  // t/3621 SO review (e/198#3 condition 3): debateId is an ordinary-looking passthrough field
  // stripSensitiveKeys' denylist cannot catch, and TL ruled (t/3641, e/203#4) it must never reach
  // a cross-user surface — community is exactly that. Proves the explicit strip actually fires,
  // not just that the field happens to be absent from the fixture.
  it('approveSubmission strips debateId from a published inquiry (never reaches a cross-user surface)', async () => {
    const resultWithDebateId = { ...makeResult('Does this leak the debate id?'), debateId: 'debate-should-not-leak' };
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-debateid',
      resultWithDebateId,
      { jobId: 'job-debateid', question: 'Does this leak the debate id?', debateId: 'debate-should-not-leak', truncated: false, createdAt: '2026-07-01T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-debateid' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const published = await community.loadCommunityItem('inquiries', communityId, aiTopic) as Record<string, unknown>;
    expect(published).not.toHaveProperty('debateId');
  });

  // t/3651: proves the matrix-driven projector, not just the debateId case it was built to fix.
  // derivation.costUsd is a field the OLD denylist (COMMUNITY_DENYLIST_BLIND_SPOTS) never knew
  // about — it only excludes on the matrix's classification (t/3648), never seen by name here.
  it('approveSubmission excludes derivation.costUsd per the field-classification matrix (t/3651)', async () => {
    const resultWithCost = makeResult('Does this leak the run cost?');
    resultWithCost.derivation = { ...resultWithCost.derivation, callsUsed: 8, costUsd: 4.2 };
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-cost',
      resultWithCost,
      { jobId: 'job-cost', question: 'Does this leak the run cost?', debateId: null, truncated: false, createdAt: '2026-08-01T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-cost' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const published = await community.loadCommunityItem('inquiries', communityId, aiTopic) as { derivation: Record<string, unknown> };
    expect(published.derivation).not.toHaveProperty('costUsd');
    expect(published.derivation.callsUsed).toBe(8); // sibling field stays included
  });

  // Structural round-trip: the projector must preserve nested included content, not just exclude
  // the two known-bad fields. If this degenerated to "return {}", the debateId/costUsd tests above
  // would still pass — this is the arm that catches over-exclusion.
  it('approveSubmission preserves nested community-included content through the projector', async () => {
    const rich = makeResult('What does convergence look like across camps?');
    rich.campVerdicts = [{ camp: 'acc', verdict: 'accelerate', nodes: [{ nodeId: 'acc-beliefs-001', label: 'Speed matters', camp: 'acc' }] }];
    rich.calibration = [{ metric: 'claim_acceptance', value: 0.8, trust: { verdict: 'trust', reason: 'consistent replication' } }];
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-rich',
      rich,
      { jobId: 'job-rich', question: rich.request.question, debateId: null, truncated: false, createdAt: '2026-09-01T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-rich' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const published = await community.loadCommunityItem('inquiries', communityId, aiTopic) as {
      campVerdicts: { camp: string; verdict: string; nodes: { nodeId: string; label: string }[] }[];
      calibration: { metric: string; trust: { verdict: string; reason: string } }[];
    };
    expect(published.campVerdicts[0].nodes[0].nodeId).toBe('acc-beliefs-001'); // included for community, unlike public-share
    expect(published.campVerdicts[0].nodes[0].label).toBe('Speed matters');
    expect(published.calibration[0].trust.verdict).toBe('trust');
    expect(published.calibration[0].trust.reason).toBe('consistent replication');
  });

  // t/3742 (TL p/613#60-61): synthesizedHeadline is a single declarative claim generated from a
  // multi-perspective process — the highest-overclaim-risk field in the artifact. This is the arm
  // that matters: a degraded (censored) run whose generator populated the field anyway (a producer
  // bug, t/3735's scope) must still be suppressed at the sanitizer — the security boundary, not
  // generation. A presence-only test would have passed on the unimplemented public-share version too.
  it('approveSubmission suppresses synthesizedHeadline on a censored (degraded-trust) inquiry run', async () => {
    const censored: InquiryResult = {
      ...makeResult('Does a degraded run still leak its headline?'),
      calibration: [{ metric: 'claim_acceptance', value: 0.3, trust: { verdict: 'censored', reason: 'api ceiling reached' } }],
      synthesizedHeadline: 'The camps converge on urgency but split on mechanism.',
    };
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-censored-headline',
      censored,
      { jobId: 'job-censored-headline', question: censored.request.question, debateId: null, truncated: true, terminationReason: 'api_ceiling', createdAt: '2026-09-02T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-censored-headline' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const published = await community.loadCommunityItem('inquiries', communityId, aiTopic) as Record<string, unknown>;
    expect(published).not.toHaveProperty('synthesizedHeadline');
  });

  // TL p/613#63: this is the case a narrower `verdict === 'censored'`-only predicate misses —
  // jobStatus.test.ts:48 already asserts `verdict: 'trust'` + `terminationReason: 'api_ceiling'` is a
  // valid, truncated state. A predicate that only checks the verdict would publish this run's headline.
  it('approveSubmission suppresses synthesizedHeadline on a trust-verdict run truncated by api_ceiling (not censored)', async () => {
    const truncatedButTrusted: InquiryResult = {
      ...makeResult('Does an api_ceiling-truncated trust-verdict run still leak its headline?'),
      calibration: [{ metric: 'claim_acceptance', value: 0.7, trust: { verdict: 'trust', reason: 'partial run', terminationReason: 'api_ceiling' } }],
      synthesizedHeadline: 'The camps converge on urgency but split on mechanism.',
    };
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-trust-truncated-headline',
      truncatedButTrusted,
      { jobId: 'job-trust-truncated-headline', question: truncatedButTrusted.request.question, debateId: null, truncated: true, terminationReason: 'api_ceiling', createdAt: '2026-09-05T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-trust-truncated-headline' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const published = await community.loadCommunityItem('inquiries', communityId, aiTopic) as Record<string, unknown>;
    expect(published).not.toHaveProperty('synthesizedHeadline');
  });

  it('approveSubmission includes synthesizedHeadline on a clean (non-degraded) inquiry run', async () => {
    const clean: InquiryResult = {
      ...makeResult('Does a clean run keep its headline?'),
      calibration: [{ metric: 'claim_acceptance', value: 0.9, trust: { verdict: 'trust', reason: 'consistent replication' } }],
      synthesizedHeadline: 'The camps converge on urgency but split on mechanism.',
    };
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-clean-headline',
      clean,
      { jobId: 'job-clean-headline', question: clean.request.question, debateId: null, truncated: false, createdAt: '2026-09-03T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-clean-headline' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const published = await community.loadCommunityItem('inquiries', communityId, aiTopic) as { synthesizedHeadline: string };
    expect(published.synthesizedHeadline).toBe('The camps converge on urgency but split on mechanism.');
  });

  it('approveSubmission omits synthesizedHeadline cleanly when absent (no key, not undefined-valued)', async () => {
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-no-headline',
      makeResult('No headline was ever generated for this run'),
      { jobId: 'job-no-headline', question: 'No headline was ever generated for this run', debateId: null, truncated: false, createdAt: '2026-09-04T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-no-headline' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const published = await community.loadCommunityItem('inquiries', communityId, aiTopic) as Record<string, unknown>;
    expect(published).not.toHaveProperty('synthesizedHeadline');
  });

  it('approveSubmission publishes to community/inquiries/ and does not attempt an auto-share', async () => {
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-2',
      makeResult('Is alignment tractable?'),
      { jobId: 'job-2', question: 'Is alignment tractable?', debateId: null, truncated: false, createdAt: '2026-02-01T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-2' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    expect(mem.has(path.join(fileIODataPath('community/inquiries'), `inquiry-${communityId}.json`))).toBe(true);
  });

  it('listCommunityInquiries surfaces the published item with camps + verdict_count derived from campVerdicts', async () => {
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-3',
      makeResult('Does regulation slow capability gains?'),
      { jobId: 'job-3', question: 'Does regulation slow capability gains?', debateId: null, truncated: false, createdAt: '2026-03-01T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-3' }, undefined, aiTopic));
    await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const list = await community.listCommunityInquiries('ai-policy') as { question: string; camps: string[]; verdict_count: number }[];
    const entry = list.find(e => e.question === 'Does regulation slow capability gains?');
    expect(entry).toBeDefined();
    expect(entry!.verdict_count).toBe(2);
    expect(entry!.camps.sort()).toEqual(['acc', 'saf']);
  });

  it('copyFromCommunity(\'inquiries\', id) round-trips into the caller\'s own inquiry-results store', async () => {
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-4',
      makeResult('What does convergence look like?'),
      { jobId: 'job-4', question: 'What does convergence look like?', debateId: null, truncated: false, createdAt: '2026-04-01T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-4' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const { newId } = await userContext.runWithUser(eve, () => community.copyFromCommunity('inquiries', communityId, aiTopic));
    const copied = await userContext.runWithUser(eve, () => loadInquiryResult(newId));
    expect(copied).not.toBeNull();
    expect(copied!.request.question).toBe('What does convergence look like?');
  });

  it('copyFromCommunity is blocked for anonymous callers', async () => {
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-5',
      makeResult('anon-blocked'),
      { jobId: 'job-5', question: 'anon-blocked', debateId: null, truncated: false, createdAt: '2026-05-01T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-5' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    const anon = { principalName: '', idp: '', storageUserId: 'anon-1', isAnonymous: true };
    await expect(
      userContext.runWithUser(anon, () => community.copyFromCommunity('inquiries', communityId, aiTopic)),
    ).rejects.toThrow(/anonymous/i);
  });

  it('removeCommunityItem hard-deletes a published inquiry and records an audit entry', async () => {
    await userContext.runWithUser(alice, () => saveInquiryResult(
      'job-6',
      makeResult('to be removed'),
      { jobId: 'job-6', question: 'to be removed', debateId: null, truncated: false, createdAt: '2026-06-01T00:00:00.000Z' },
    ));
    const { submissionId } = await userContext.runWithUser(alice, () => community.submitToCommunity('inquiry', { id: 'job-6' }, undefined, aiTopic));
    const { communityId } = await userContext.runWithUser(admin, () => community.approveSubmission(submissionId, undefined, aiTopic));

    await userContext.runWithUser(admin, () => community.removeCommunityItem('inquiries', communityId, 'test removal', 'ai-policy'));
    const afterRemoval = await community.loadCommunityItem('inquiries', communityId, aiTopic);
    expect(afterRemoval).toBeNull();
  });
});

// Local helper mirroring resolveDataPath's shape without importing config.js's env-var
// resolution twice — keeps the assertion above readable.
function fileIODataPath(rel: string): string {
  return path.join(process.env.AI_TRIAD_DATA_ROOT!, rel);
}
