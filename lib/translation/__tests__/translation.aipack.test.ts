// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2818 (decision t/2803#3): this file reads the real dictionary in the AI data repository, so it is a *.aipack.test.ts: the platform run excludes it, the compatibility run
// includes only it, and an absent data root is a skip, or a failure under AI_TRIAD_REQUIRE_DATA=1 (lib/test-support/aiPackData.ts). What it expects of the real data is a
// WARN (t/3844); only data that cannot be read fails. The tests of the pipeline's code are in translationCode.test.ts.

import { it } from 'vitest';
import path from 'path';
import { describeAiPack } from '../../test-support/aiPackData';
import { expectOfData } from '../../test-support/dataWarning';
import { loadDictionary } from '../../dictionary/__tests__/vocabularyBaseline';
import { BUILTIN_AI_CONTEXT } from '../../topic/builtinContext';
import { translateDocument } from '../pipeline';
import { DEFAULT_CONFIG, loadSenseEmbeddings } from './pipelineSettings';

// ── What we expect of the real data (warns) ────────────

describeAiPack('translation over the real dictionary', (dataRoot) => {
  it('runs, and finds the terms and sense embeddings it needs', async () => {
    const realDir = path.join(dataRoot, 'dictionary');
    const loader = loadDictionary(realDir); // throws when the dictionary cannot be read or is empty
    const senseEmbeddings = loadSenseEmbeddings(realDir);
    const problems: string[] = [];
    for (const colloquial of ['alignment', 'safety', 'risk', 'governance']) {
      const term = loader.getColloquial(colloquial);
      if (!term) { problems.push(`colloquial term ${colloquial} is missing`); continue; }
      for (const { standardized_term } of term.resolves_to) {
        if (!senseEmbeddings.entries[standardized_term]) problems.push(`no sense embedding for ${standardized_term}`);
      }
    }
    const result = await translateDocument('AI alignment, safety, risk and governance are debated.', { config: DEFAULT_CONFIG, loader, senseEmbeddings, topic: BUILTIN_AI_CONTEXT });
    if (result.records.length === 0) problems.push('the pipeline found no term in a sentence about alignment, safety, risk and governance');
    expectOfData('Translation data is not what the tests expect', problems);
  });
});
