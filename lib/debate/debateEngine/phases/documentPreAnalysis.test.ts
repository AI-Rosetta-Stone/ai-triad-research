// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2820: the pre-analysis prompt takes each seat's camp from the debate's topic, and says so when a seat is not one of them.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../../documentAnalysis.js', () => ({
  buildTaxonomySample: vi.fn(() => []),
  documentAnalysisPrompt: vi.fn(() => ({ prompt: 'p', truncationMetrics: {} })),
}));

import { runDocumentAnalysis } from './documentPreAnalysis.js';
import { documentAnalysisPrompt } from '../../documentAnalysis.js';
import { createTopicContext, parseTopicManifest } from '../../../topic/browser.js';
import type { DebateEngineInternals } from '../internals.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

describe('runDocumentAnalysis seats (t/2820)', () => {
  it('passes the pack camps, and WARNs for a seat the topic does not have', async () => {
    const engine = {
      topic: orchard,
      config: { activePovers: ['grower', 'skeptic'], sourceContent: 'text' },
      session: { id: 'd', topic: { final: 'Tariffs' }, context_rot: { stages: [] } },
      taxonomy: {},
      progress: vi.fn(),
      warn: vi.fn(),
      generate: vi.fn(async () => '{}'),
    } as unknown as DebateEngineInternals;
    await runDocumentAnalysis(engine);
    expect(vi.mocked(documentAnalysisPrompt).mock.calls[0][2]).toEqual(['grower', 'skeptic']);
    expect(engine.warn).toHaveBeenCalledTimes(1);
    expect(String((vi.mocked(engine.warn).mock.calls[0][1] as Error).message)).toContain('"skeptic"');
  });
});
