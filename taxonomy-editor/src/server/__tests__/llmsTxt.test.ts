// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2748: the /llms.txt route list is built from the topic's own camps. For the AI topic it is byte-equal to the former static text (a fixture taken from it before the change).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildLlmsTxt } from '../llmsTxt.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const before = fs.readFileSync(path.resolve(__dirname, 'fixtures', 'llms-ai-topic.before-t2748.md'), 'utf8');

describe('buildLlmsTxt (t/2748)', () => {
  it('the AI topic: byte-equal to the former static text', () => {
    expect(buildLlmsTxt(BUILTIN_AI_CONTEXT.camps)).toBe(before);
  });
  it('another topic: the example link and the pov list name ITS camps, plus cc, and none of the AI prefixes', () => {
    const energy = nonAiTopicContext();
    const text = buildLlmsTxt(energy.camps);
    const prefixes = energy.camps.map((c) => c.prefix);
    expect(text).toContain(`[Taxonomy by POV](/api/taxonomy/${prefixes[0]})`);
    expect(text).toContain(`(\`pov\` = ${[...prefixes, 'cc'].map((x) => `\`${x}\``).join(' | ')})`);
    expect(text).not.toContain('`pov` = `acc`');
    expect(text).not.toContain('/api/taxonomy/acc)');
  });
  it('a topic with no camps names cc alone', () => {
    const text = buildLlmsTxt([]);
    expect(text).toContain('[Taxonomy by POV](/api/taxonomy/cc)');
    expect(text).toContain('(`pov` = `cc`)');
  });
});
