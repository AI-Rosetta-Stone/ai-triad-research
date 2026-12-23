// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/2803: the real AI data passes the manifest checks. Moved out of documentCheck.test.ts, which now runs without the data repository; this file needs it
// (the platform run excludes *.aipack.test.ts, the compatibility run includes only it; AI_TRIAD_REQUIRE_DATA=1 makes an absent data root a failure).

import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { describeAiPack } from '../test-support/aiPackData.js';
import { BUILTIN_AI_CONTEXT } from './browser.js';
import { checkPovTaxonomyDocument, checkSituationsDocument } from './documentCheck.js';

describeAiPack('the real AI data passes the manifest checks', (root) => {
  const dir = path.join(root, 'taxonomy', 'Origin');
  const read = (rel: string): unknown => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
  it('the three camp files and situations.json have no problems', () => {
    for (const camp of BUILTIN_AI_CONTEXT.campKeys) expect(checkPovTaxonomyDocument(BUILTIN_AI_CONTEXT, read(`${camp}.json`)), `${camp}.json`).toEqual([]);
    expect(checkSituationsDocument(BUILTIN_AI_CONTEXT, read('situations.json'))).toEqual([]);
  });
});
