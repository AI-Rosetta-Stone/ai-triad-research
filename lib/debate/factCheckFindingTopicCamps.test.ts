// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778: the fact-check finding's raw-identifier rule takes the topic's camp prefixes. On pack-b (orchard-trade: grw-, brk-, crt-) a
// finding naming one of its node ids is dropped, where before it reached the reader; the built-in AI topic builds RAW_ID's own pattern.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFactCheckFinding, rawIdPatternIn, RAW_ID } from './factCheckFinding.js';
import { validateFactCheckResult } from './factCheckValidator.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const finding = (text: string, camps: typeof orchard) => parseFactCheckFinding({ finding: `Accurate. ${text}`, finding_points: ['a'] }, 'supported', camps);

describe('the fact-check raw-identifier rule with the topic camps (t/2778)', () => {
  it('the AI topic builds exactly RAW_ID', () => {
    const p = rawIdPatternIn(BUILTIN_AI_CONTEXT);
    expect(p.source).toBe(RAW_ID.source);
    expect(p.flags).toBe(RAW_ID.flags);
  });

  it.each(['grw-beliefs-001', 'brk-desires-002', 'CRT-intentions-003', 'cc-beliefs-004'])('orchard-trade: drops a finding that names %s', (id) => {
    expect(finding(`The claim matches ${id} closely enough here.`, orchard)).toEqual({ dropped: `finding contains a raw identifier ('${id}')` });
  });

  it('orchard-trade: an AI prefix is not one of its ids, and the arXiv, conflict and URL forms still drop', () => {
    expect(finding('The claim matches acc-beliefs-012 closely enough here.', orchard).dropped).toBeUndefined();
    expect(finding('Confirmed by https://example.org/report on the figure.', orchard).dropped).toBe("finding contains a raw identifier ('https://example.org/report')");
  });

  it('validateFactCheckResult passes the camps through', () => {
    const raw = { verdict: 'supported', explanation: 'x', finding: 'Accurate. The claim matches grw-beliefs-001 closely enough here.', finding_points: ['a'] };
    expect(validateFactCheckResult(raw, orchard, 'd1').finding).toBeUndefined();
    expect(validateFactCheckResult(raw, BUILTIN_AI_CONTEXT, 'd1').finding).toContain('grw-beliefs-001');
  });
});
