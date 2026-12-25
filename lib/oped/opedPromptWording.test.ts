// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The two op-ed prompts that named AI follow the open topic (t/3272): the AI topic reads what it read before, another topic reads none of it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTopicContext, parseTopicManifest } from '../topic/browser.js';
import { BUILTIN_AI_OPED_WORDING } from '../topic/builtinAiWording.js';
import { assembleSourceBriefPrompt, loadAndAssemblePrompt, type PromptContext } from './promptLoader.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const prompts = path.join(here, 'prompts');
const root = path.join(here, '../topic/__fixtures__/two-pack/pack-a');
const pack = createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(root, 'topic.json'), 'utf8')), 'pack-a'), { packRoot: root });

const ctx: PromptContext = {
  topic: 'T', params: { wordCount: 800 } as PromptContext['params'], pov: 'safetyist', povLabel: 'Label', voiceBlock: 'VOICE',
  groundingNodes: 'G', situations: 'S', sourceMaterial: 'M', outletGuidance: 'O', targetWords: 800,
};
const AI_WORDS = /artificial intelligence|industry AI lab/; // line 36 of the system prompt means AI-writing tells, on any topic

describe('op-ed prompts and the open topic', () => {
  it('the AI topic reads the sentences it always did', () => {
    expect(loadAndAssemblePrompt(prompts, ctx).system).toContain('one of the four camps in a debate over the trajectory of artificial intelligence.');
    const brief = assembleSourceBriefPrompt(prompts, 'M');
    expect(brief).toContain('- "actor_type": what KIND of actor that author is — one of "industry AI lab",');
    expect(brief).not.toContain('industry company');
    expect(brief).not.toContain('{{');
  });

  it('another topic reads its own domain and no AI wording', () => {
    const { system } = loadAndAssemblePrompt(prompts, { ...ctx, topicContext: pack });
    expect(system).toContain(`camps in a debate over ${pack.domainPhrase}.`);
    expect(system).not.toMatch(AI_WORDS);
    const brief = assembleSourceBriefPrompt(prompts, 'M', pack);
    expect(brief).toContain('one of "industry company",');
    expect(brief).not.toMatch(AI_WORDS);
    expect(brief).not.toContain('{{');
  });

  it('a value the caller inserts is never read as a token', () => {
    expect(assembleSourceBriefPrompt(prompts, '{{TOPIC_NAME}}', pack)).toContain('{{TOPIC_NAME}}');
  });
});

// PowerShell renders the same two prompts from its own copy of the AI text (t/3272#12), so the two copies must match.
describe('the AI text of the op-ed prompts', () => {
  const fallback = fs.readFileSync(path.join(here, '../../scripts/AITriad/Private/AIWordingFallback.ps1'), 'utf8');
  it.each(Object.values(BUILTIN_AI_OPED_WORDING).flatMap((slot) => Object.entries(slot)))('%s is the same in PowerShell', (key, text) => {
    expect(fallback).toContain(`'${key}' = '${text.replaceAll("'", "''")}'`);
  });
});
