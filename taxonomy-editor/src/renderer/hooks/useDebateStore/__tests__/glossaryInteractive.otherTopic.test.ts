// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3134: the app's glossary pass says which topic it is on: a debate on another topic sends no AI example, and the AI topic keeps them.

import { describe, it, expect, afterEach } from 'vitest';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic, type TopicContext } from '@lib/topic/browser';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../../../topic/documentTopic';
import { makeSession, mockApi } from './storeTestHarness';
import { runInteractiveGlossaryPass } from '../shared/glossaryRun';

const AI_EXAMPLES = /EU AI Act|Anthropic|GPT-4|ImageNet/;

function otherTopic(): TopicContext {
  const manifest = { ...structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)), id: 'tidal-power' };
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

async function glossaryPromptOn(topic: TopicContext): Promise<string> {
  resetDocumentTopicForTests();
  bindDocumentTopic(topic);
  mockApi.generateText.mockReset();
  mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ terms: [] }) });
  const debate = makeSession({ phase: 'debate', transcript: [{ id: 'e1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'The array pays for itself.', taxonomy_refs: [] }] });
  await runInteractiveGlossaryPass(() => ({ activeDebate: debate, communityReadOnly: false }), () => {}, 'gemini-2.0-flash');
  return String(mockApi.generateText.mock.calls[0][0]);
}

describe('interactive glossary pass: the topic reaches the prompt (t/3134)', () => {
  afterEach(() => resetDocumentTopicForTests());

  it('sends no AI example for a debate on another topic', async () => {
    const prompt = await glossaryPromptOn(otherTopic());
    expect(prompt).toContain('a named law, agency, company, product or published standard');
    expect(prompt).not.toMatch(AI_EXAMPLES);
  });

  it('keeps the AI topic\'s examples', async () => {
    expect(await glossaryPromptOn(BUILTIN_AI_CONTEXT)).toContain('the EU AI Act, Anthropic, GPT-4, ImageNet, ISO 27001');
  });
});
