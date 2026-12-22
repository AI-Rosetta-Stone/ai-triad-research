// t/2762: the attribute-extraction prompt the AI topic sends must not change (t/2740 rule 1), and a topic whose
// camps are not the AI camps must not see them in it.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest, type TopicContext } from '@lib/topic/browser';
import { buildAttributeExtractionUserPrompt } from './userPromptBuilders';

const FIXTURE_PACK = path.resolve(__dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-a');

function packACtx(): TopicContext {
  return createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(FIXTURE_PACK, 'topic.json'), 'utf-8')), 'two-pack/pack-a'), { packRoot: FIXTURE_PACK });
}

describe('buildAttributeExtractionUserPrompt', () => {
  it('the AI topic sends the interpretation lines it sent before t/2762', () => {
    const prompt = buildAttributeExtractionUserPrompt(BUILTIN_AI_CONTEXT, {
      id: 'acc-beliefs-001', label: 'My Label', description: 'The description', pov: 'accelerationist', category: 'Beliefs',
      interpretations: {
        accelerationist: { belief: 'b', desire: 'd', intention: 'i', summary: 'A summary' },
        safetyist: { belief: 'b', desire: 'd', intention: 'i', summary: 'Another summary' },
        skeptic: { belief: 'b', desire: 'd', intention: 'i', summary: 'A third summary' },
      },
    });
    expect(prompt).toContain('\n  Accelerationist Interpretation: A summary\n  Safetyist Interpretation: Another summary\n  Skeptic Interpretation: A third summary');
  });

  it('a topic whose camps are not the AI camps sees no AI camp name in it', () => {
    const prompt = buildAttributeExtractionUserPrompt(packACtx(), {
      id: 'bld-beliefs-001', label: 'My Label', description: 'The description', pov: 'builder', category: 'Beliefs',
      interpretations: {
        builder: { belief: '', desire: '', intention: '', summary: 'A summary' },
        steward: { belief: '', desire: '', intention: '', summary: 'Another summary' },
        witness: { belief: '', desire: '', intention: '', summary: 'A third summary' },
      },
    });
    expect(prompt).not.toMatch(/accelerationist|safetyist|skeptic/i);
    expect(prompt).toContain('\n  Builder Interpretation: A summary\n  Steward Interpretation: Another summary\n  Witness Interpretation: A third summary');
  });
});
