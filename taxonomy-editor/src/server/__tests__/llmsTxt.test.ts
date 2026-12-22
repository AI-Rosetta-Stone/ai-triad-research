// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2748: the /llms.txt route list is built from the topic's own camps. For the AI topic it is byte-equal to the former static text (a fixture taken from it before the change).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildLlmsTxt } from '../llmsTxt.js';
import { PRODUCT_NAME } from '../../../../lib/electron-shared/productName.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const before = fs.readFileSync(path.resolve(__dirname, 'fixtures', 'llms-ai-topic.before-t2748.md'), 'utf8');

describe('buildLlmsTxt (t/2748)', () => {
  // D-232 (t/2761, PA t/2761#2): the product's name changed, so the AI topic's text equals the former static text EXCEPT the product's name in the first line; the fixture is a record of the old text and stays as it is.
  it('the AI topic: equal to the former static text except the product name in its first line', () => {
    const first = '# AI Triad Research — Taxonomy Editor';
    expect(before.startsWith(first)).toBe(true);
    expect(buildLlmsTxt(BUILTIN_AI_CONTEXT.camps)).toBe(`# ${PRODUCT_NAME} — Taxonomy Editor${before.slice(first.length)}`);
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
