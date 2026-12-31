// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2818 (decision t/2803#3): this file reads the real dictionary in the AI data repository, so it is a *.aipack.test.ts: the platform run excludes it, the compatibility run
// includes only it, and an absent data root is a skip, or a failure under AI_TRIAD_REQUIRE_DATA=1. What it expects of the real dictionary is a WARN (t/3844); only a
// dictionary that cannot be read fails. The loader and lint tests are in dictionaryCode.test.ts.

import { it } from 'vitest';
import path from 'path';
import { describeAiPack } from '../../test-support/aiPackData';
import { expectOfData } from '../../test-support/dataWarning';
import { loadDictionary } from './vocabularyBaseline';
import { lintDictionary } from '../lint';

// ── What we expect of the real dictionary (warns) ───────

describeAiPack('the real dictionary', (dataRoot) => {
  const dictionaryDir = path.join(dataRoot, 'dictionary');

  it('still holds the terms the apps name, and keeps its own rules', () => {
    const loader = loadDictionary(dictionaryDir); // throws when the dictionary cannot be read or is empty
    const problems: string[] = [];
    for (const canonical of ['safety_alignment', 'commercial_alignment', 'alignment_compliance', 'autonomy_machine', 'bias_systemic', 'fairness_procedural']) {
      if (!loader.getStandardized(canonical)) problems.push(`standardized term ${canonical} is missing`);
    }
    for (const colloquial of ['alignment', 'risk', 'safety', 'autonomy', 'bias', 'fairness']) {
      if (!loader.getColloquial(colloquial)) problems.push(`colloquial term ${colloquial} is missing`);
    }
    // Floors, not exact counts (t/2818): the dictionary had 69 and 39 terms on 2026-12-22.
    if (loader.listStandardized().length < 32) problems.push(`only ${loader.listStandardized().length} standardized terms (32 expected at least)`);
    if (loader.listColloquial().length < 14) problems.push(`only ${loader.listColloquial().length} colloquial terms (14 expected at least)`);
    const alignment = loader.getStandardized('safety_alignment');
    if (alignment && (alignment.display_form !== 'alignment (safety)' || alignment.coinage_status !== 'accepted')) {
      problems.push(`safety_alignment is shown as "${alignment.display_form}" and is ${alignment.coinage_status}`);
    }
    const nodeIds = new Set(loader.listStandardized().flatMap(t => t.used_by_nodes));
    problems.push(...lintDictionary(loader, nodeIds).map(v => `${v.file}: ${v.message}`));
    expectOfData('The dictionary is not what the tests expect', problems);
  });
});

// ── Loader tests ────────────────────────────────────────
