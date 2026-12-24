// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3259: a published debate stored with policy positions is served without them, and the stored file is left as it was.

import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const { dataRoot } = vi.hoisted(() => {
  const root = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 't3259-')) as string;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { dataRoot: root };
});

import { loadCommunityItem } from '../community/communityRead.js';
import { communityDebatesDir } from '../community/communityPaths.js';
import { withoutPolicyPositions } from '../community/argumentNetworkProjection.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

const topic = { id: BUILTIN_AI_MANIFEST.topic.id, manifest: BUILTIN_AI_MANIFEST } as unknown as TopicContext;
const synthesis = {
  policy_implications: [{ disagreement: 'd', policy_refs: ['pol-001'], implication: 'i', positions: [{ pover: 'prometheus', stance: 'OLD-STANCE' }] }],
};

afterAll(() => fs.rmSync(dataRoot, { recursive: true, force: true }));

describe('policy positions are left out of a served community debate (t/3259)', () => {
  it('drops them from metadata.synthesis and from JSON content, keeps the rest, and does not rewrite the file', async () => {
    const file = path.join(communityDebatesDir(), 'debate-old1.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const stored = JSON.stringify({
      id: 'old1', title: 'T', phase: 'closed', active_povers: [],
      transcript: [{ id: 'C1', type: 'concluding', speaker: 'system', timestamp: '2026-01-01T00:00:00Z', taxonomy_refs: [], content: JSON.stringify(synthesis), metadata: { synthesis } }],
    });
    fs.writeFileSync(file, stored);

    const item = await loadCommunityItem('debates', 'old1', topic) as { transcript: { content: string; metadata: { synthesis: typeof synthesis } }[] };

    const kept = { disagreement: 'd', policy_refs: ['pol-001'], implication: 'i' };
    expect(item.transcript[0].metadata.synthesis.policy_implications).toEqual([kept]);
    expect(JSON.parse(item.transcript[0].content).policy_implications).toEqual([kept]);
    expect(JSON.stringify(item)).not.toContain('OLD-STANCE');
    expect(fs.readFileSync(file, 'utf8')).toBe(stored);
  });

  it('returns a synthesis without positions, or a non-object, as given', () => {
    const clean = { policy_implications: [{ implication: 'i' }] };
    expect(withoutPolicyPositions(clean)).toBe(clean);
    expect(withoutPolicyPositions(undefined)).toBeUndefined();
    expect(withoutPolicyPositions('text')).toBe('text');
  });
});
