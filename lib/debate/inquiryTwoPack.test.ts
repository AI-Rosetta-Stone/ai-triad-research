// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: runs a fixture pack; BUILTIN_AI_CONTEXT is used to assert the AI topic keeps `cc`

// @vitest-environment node
// t/3110: an inquiry on a pack with other camp keys grounds each of its camps, debates them, and returns an answer that passes that topic's
// result schema, with no `cc` in the prompt or the answer. The debate and the model are stubbed.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadModelRegistry } from '../ai-client/index.js';
import { createInquirySchemas } from '../inquiry/index.js';
import type { InquiryResult } from '../inquiry/schema.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import type { DebateConfig } from './debateEngine.js';
import { inquirySynthesisPrompt } from './prompts/inquiry.js';
import { runInquiryPipeline } from './inquiryPipeline.js';
import { loadTaxonomyFor } from './taxonomyLoader.js';
import { selectTopic, type SelectedTopic } from './topicSelect.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACK = path.join(HERE, '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');

describe('an inquiry on another topic pack (t/3110)', () => {
  let topic: SelectedTopic;
  let result: InquiryResult;
  let debated: DebateConfig;
  let synthesisPrompt = '';
  let returnedCamp = '';

  const ask = async (campInAnswer?: string): Promise<InquiryResult> => {
    const taxonomy = loadTaxonomyFor(topic.ctx);
    const povNodes = Object.values(taxonomy.camps).flatMap(c => c.nodes);
    // Embedding producers stamp a camp by its name, as the fixture's own embeddings do.
    const nodeEmbeddings = Object.fromEntries(povNodes.map(n => [n.id, { pov: topic.ctx.campByPrefix(n.id.split('-')[0])!.key, vector: [1, 0] }]));
    return runInquiryPipeline({ question: 'What should happen next?', fidelity: 'quick' }, {
      registry: loadModelRegistry(path.join(HERE, '..', '..')),
      taxonomy: { povNodes, situationNodes: [], nodeEmbeddings },
      camps: topic.ctx,
      embed: async texts => texts.map(() => [1, 0]),
      runDebate: async config => {
        debated = config;
        return { session: { id: 'inq-1', topic: { final: config.topic }, transcript: [], argument_network: { nodes: [], edges: [] } } as never };
      },
      adapter: {
        generateText: async (prompt: string) => {
          synthesisPrompt = prompt;
          const verdicts = campInAnswer ? [{ camp: campInAnswer, verdict: 'v', nodeIds: [] }]
            : topic.ctx.camps.map(c => ({ camp: c.prefix, verdict: 'v', nodeIds: [`${c.prefix}-beliefs-002`] }));
          returnedCamp = verdicts[0].camp;
          return JSON.stringify({ campVerdicts: verdicts, convergences: [], evidenceLayers: [], unresolvedGaps: [], singleRunCaveat: 'one run' });
        },
      },
    });
  };

  beforeAll(async () => {
    topic = await selectTopic(PACK, PACK);
    result = await ask();
  }, 60_000);

  it('grounds every camp of the pack, and no other', () => {
    expect(Object.keys(result.grounding.nodesByCamp).sort()).toEqual(['bld', 'stw', 'wit']);
    expect(Object.keys(result.grounding.campCoverage ?? {}).sort()).toEqual(['bld', 'stw', 'wit']);
  });

  it('debates the pack\'s camps', () => {
    expect(debated.activePovers).toEqual(['builder', 'steward', 'witness']);
  });

  it('returns an answer that passes this topic\'s result schema', () => {
    expect(() => createInquirySchemas(topic.ctx).parseResult(result)).not.toThrow();
    expect(result.campVerdicts.map(v => v.camp)).toEqual(['bld', 'stw', 'wit']);
  });

  it('says `cc` nowhere in the prompt or the answer, while the AI topic\'s prompt still asks for it', () => {
    expect(synthesisPrompt).toContain('(bld, stw, wit).');
    expect(synthesisPrompt).not.toMatch(/\bcc\b/);
    expect(JSON.stringify(result)).not.toMatch(/\bcc\b/);
    expect(inquirySynthesisPrompt(BUILTIN_AI_CONTEXT, 'q', 'h', 's', 'g')).toContain(', cc).');
  });

  it('refuses a camp that is not the topic\'s, as the AI topic\'s schema does for one of its own', async () => {
    await expect(ask('acc')).rejects.toThrow();
    expect(returnedCamp).toBe('acc');
  });
});
