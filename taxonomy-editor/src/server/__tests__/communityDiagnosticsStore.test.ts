// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3052: published diagnostics end to end against a real tmp data root: consent, review, serving, removal.

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const admin = vi.hoisted(() => ({ value: false }));
vi.mock('../community/communityAdmin.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../community/communityAdmin.js')>()),
  isAdmin: () => admin.value,
}));

const { dataRoot } = vi.hoisted(() => {
  const root = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 't3052-')) as string;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { dataRoot: root };
});

import { submitToCommunity, approveSubmission } from '../community/communitySubmissions.js';
import { loadCommunityItem, listCommunityDebates } from '../community/communityRead.js';
import { removeCommunityItem } from '../community/communityRemoval.js';
import { readPublishedDiagnostics, previewSubmissionDiagnostics, diagnosticsFileName } from '../community/communityDiagnosticsStore.js';
import { getUserContentBackend } from '../storage/fileIO.js';
import { communityDebatesDir, submissionsDir } from '../community/communityPaths.js';
import { runWithUser } from '../security/userContext.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

const topic = { id: BUILTIN_AI_MANIFEST.topic.id, manifest: BUILTIN_AI_MANIFEST } as unknown as TopicContext;
const debate = () => ({
  id: 'd1', title: 'T', phase: 'closed', active_povers: [],
  transcript: [{ id: 'E1', type: 'statement', speaker: 'prometheus', content: 'hello', timestamp: '2026-01-01T00:00:00Z' }],
  diagnostics: { enabled: true, entries: { E1: { prompt: 'the prompt', model: 'm' } }, overview: { total_ai_calls: 1 } },
});

const asUser = <T>(fn: () => Promise<T>): Promise<T> => runWithUser({ userId: 'u1', storageUserId: 'u1', isAnonymous: false } as never, fn) as Promise<T>;

async function publish(ack: unknown): Promise<{ communityId: string; submitted: string | undefined }> {
  const res = await asUser(() => submitToCommunity('debate', { ...debate(), id: `d-${Math.random()}` }, undefined, topic, { publishDiagnosticsAck: ack }));
  const { communityId } = await approveSubmission(res.submissionId, undefined, topic);
  return { communityId, submitted: res.diagnostics_status };
}

const sibling = (id: string) => path.join(communityDebatesDir(), diagnosticsFileName(id));

beforeEach(() => {
  fs.rmSync(communityDebatesDir(), { recursive: true, force: true });
  fs.rmSync(submissionsDir(), { recursive: true, force: true });
});
afterAll(() => fs.rmSync(dataRoot, { recursive: true, force: true }));

describe('publishing diagnostics (t/3052)', () => {
  it.each([undefined, false, 'true', 1])('publishes none when the acknowledgement is %s', async (ack) => {
    const { communityId, submitted } = await publish(ack);
    expect(submitted).toBe('not_published');
    expect(fs.existsSync(sibling(communityId))).toBe(false);
    expect(await readPublishedDiagnostics(communityId, topic)).toBeNull();
    expect((await loadCommunityItem('debates', communityId, topic) as { diagnostics_status: string }).diagnostics_status).toBe('not_published');
  });

  it('writes the sibling file, marks the item, and keeps diagnostics out of the item', async () => {
    const { communityId, submitted } = await publish(true);
    expect(submitted).toBe('published');
    const item = await loadCommunityItem('debates', communityId, topic) as Record<string, unknown>;
    expect(item.diagnostics_status).toBe('published');
    expect(item.diagnostics).toBeUndefined();
    const doc = JSON.parse((await readPublishedDiagnostics(communityId, topic))!);
    expect(doc.diagnostics.entries.E1.prompt).toBe('the prompt');
  });

  it('keeps the sibling out of listings and item reads', async () => {
    const { communityId } = await publish(true);
    expect((await listCommunityDebates(BUILTIN_AI_CONTEXT)).map(d => (d as { id: string }).id)).toEqual([communityId]);
    expect(await loadCommunityItem('debates', `${communityId}-diagnostics`, topic)).toBeNull();
    expect(await readPublishedDiagnostics(`${communityId}-diagnostics`, topic)).toBeNull();
  });

  it('shows the reviewer of a pending debate what would be published', async () => {
    const { submissionId } = await asUser(() => submitToCommunity('debate', debate(), undefined, topic, { publishDiagnosticsAck: true }));
    const preview = JSON.parse((await previewSubmissionDiagnostics(submissionId, topic))!);
    expect(preview.diagnostics.entries.E1.prompt).toBe('the prompt');
  });

  it('tells an auto-approved admin that nothing was published when the write failed (t/3075)', async () => {
    const backend = getUserContentBackend();
    const write = backend.writeFile.bind(backend);
    const spy = vi.spyOn(backend, 'writeFile').mockImplementation((p, ...rest) =>
      p.endsWith('-diagnostics.json') ? Promise.reject(new Error('disk full')) : write(p, ...rest));
    admin.value = true;
    try {
      const res = await asUser(() => submitToCommunity('debate', debate(), undefined, topic, { publishDiagnosticsAck: true }));
      expect(res.diagnostics_status).toBe('not_published');
    } finally {
      admin.value = false;
      spy.mockRestore();
    }
  });

  it('removes the sibling with the debate, and never serves an orphan', async () => {
    const { communityId } = await publish(true);
    await removeCommunityItem('debates', communityId, undefined, 'ai-policy');
    expect(fs.existsSync(sibling(communityId))).toBe(false);

    fs.mkdirSync(communityDebatesDir(), { recursive: true });
    fs.writeFileSync(sibling(communityId), '{}');
    expect(await readPublishedDiagnostics(communityId, topic)).toBeNull();
  });
});
