// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3219: a published debate carries per-statement evidence counts, equal to the Evidence page's rows, set by the server only.

import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const { dataRoot } = vi.hoisted(() => {
  const root = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 't3219-')) as string;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { dataRoot: root };
});

import { submitToCommunity, approveSubmission, copyFromCommunity } from '../community/communitySubmissions.js';
import { loadCommunityItem } from '../community/communityRead.js';
import { readPublishedDiagnostics } from '../community/communityDiagnosticsStore.js';
import { communityDebatesDir } from '../community/communityPaths.js';
import { loadDebateSession } from '../storage/fileIO.js';
import { runWithUser } from '../security/userContext.js';
import { evidenceRowsOf } from '../../../../lib/debate/evidenceRows.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

const topic = { id: BUILTIN_AI_MANIFEST.topic.id, manifest: BUILTIN_AI_MANIFEST } as unknown as TopicContext;
const asUser = <T>(fn: () => Promise<T>): Promise<T> => runWithUser({ userId: 'u1', storageUserId: 'u1', isAnonymous: false } as never, fn) as Promise<T>;
const said = (id: string) => ({ id, type: 'statement', speaker: 'prometheus', content: 'hello', timestamp: '2026-01-01T00:00:00Z' });
const evidence = (work_product: unknown) => ({ stage_diagnostics: [{ stage: 'brief', work_product: {} }, { stage: 'evidence', work_product }] });

const entries = {
  E1: evidence({ facts: [{ claim: 'a' }, { claim: '  ' }], keyPoints: [{ point: 'b' }, {}] }),
  E2: evidence({ facts: [], keyPoints: [] }),
  E3: { prompt: 'no stages' },
  GONE: evidence({ facts: [{ claim: 'from a deleted statement' }] }),
};
const transcript = [said('E1'), said('E2'), said('E3')];
const debate = (id: string) => ({
  id, title: 'T', phase: 'closed', active_povers: [], transcript,
  evidence_counts: { E1: 99, E3: 7 }, // a submitter's own counts
  diagnostics: { enabled: true, entries, overview: {} },
});

async function publish(id: string, ack: boolean, edits?: Record<string, unknown>): Promise<{ communityId: string; item: Record<string, unknown> }> {
  const { submissionId } = await asUser(() => submitToCommunity('debate', debate(id), undefined, topic, { publishDiagnosticsAck: ack }));
  const { communityId } = await approveSubmission(submissionId, edits, topic);
  return { communityId, item: await loadCommunityItem('debates', communityId, topic) as Record<string, unknown> };
}

afterAll(() => fs.rmSync(dataRoot, { recursive: true, force: true }));

describe('evidence counts on a published debate (t/3219)', () => {
  // The Evidence page lists evidenceRowsOf's rows; the server may not import the page's module, so compare with the shared rule.
  it('equal the Evidence page rows, for published statements only', async () => {
    const { communityId, item } = await publish('d1', true);
    const file = JSON.parse((await readPublishedDiagnostics(communityId, topic))!);
    const rows = transcript.map(({ id }) => [id, evidenceRowsOf(file.diagnostics.entries[id]?.stage_diagnostics?.find((s: { stage: string }) => s.stage === 'evidence')?.work_product).length] as const);
    expect(item.evidence_counts).toEqual(Object.fromEntries(rows.filter(([, n]) => n > 0)));
    expect(item.evidence_counts).toEqual({ E1: 2 });
  });

  it('are absent without published diagnostics, whatever the submitter or an edit sent', async () => {
    const { item } = await publish('d2', false, { evidence_counts: { E1: 5 } });
    expect(item.diagnostics_status).toBe('not_published');
    expect(item).not.toHaveProperty('evidence_counts');
  });

  it('are not carried into a personal copy', async () => {
    const { communityId } = await publish('d3', true);
    const { newId } = await asUser(() => copyFromCommunity('debates', communityId, topic));
    expect(await asUser(() => loadDebateSession(newId))).not.toHaveProperty('evidence_counts');
  });

  it('leave an older item without counts as it was, and drop non-counts from a stored one', async () => {
    const dir = communityDebatesDir();
    fs.mkdirSync(dir, { recursive: true });
    const write = (id: string, extra: object) => fs.writeFileSync(path.join(dir, `debate-${id}.json`), JSON.stringify({ id, title: 'T', transcript, ...extra }));
    write('old', { diagnostics_status: 'published' });
    write('odd', { evidence_counts: { E1: 2, E2: 0, E3: 'x' } });
    expect(await loadCommunityItem('debates', 'old', topic)).not.toHaveProperty('evidence_counts');
    expect((await loadCommunityItem('debates', 'odd', topic) as Record<string, unknown>).evidence_counts).toEqual({ E1: 2 });
  });
});
