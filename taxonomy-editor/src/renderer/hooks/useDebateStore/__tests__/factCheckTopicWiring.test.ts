// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778: both debate-store fact-check paths validate the model's answer with the document topic's camps, read at call time through the
// store's topic accessor, so a non-AI topic's node ids are kept out of a finding (lib/debate/factCheckFindingTopicCamps.test.ts pins the
// rule itself). Source pins, as in domainPhraseWiring.test.ts: each call site passes storeTopic() as the second argument (the camps).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel: string) => readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const calls = (src: string) => src.match(/validateFactCheckResult\([^;]*\);/g) ?? [];

describe('the debate store validates fact checks with the document topic (t/2778)', () => {
  it.each(['shared/argumentNetwork.ts', 'slices/synthesisSlice.ts'])('%s passes storeTopic() at its one call', (rel) => {
    const found = calls(read(rel));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^validateFactCheckResult\([^;]*?,\s*storeTopic\(\),\s*\S/);
  });
});
