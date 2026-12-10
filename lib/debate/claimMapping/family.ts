// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The judge must come from a different model family than the extractor (claim-extraction spec r5 step 6; TL t/1272#8). The relation
 * judge and the faithfulness judge are one model (usage id `claims.relation` points at the step-6 judge's model), so one check
 * covers both. Fail closed: two ids in one family, or an id whose family cannot be read, is an error, never a pass.
 */

import { ActionableError } from '../errors.js';
import { parseVersionedModelId } from '../../ai-client/registry.js';

/** The family of a model id (for example `gemini-pro`, `gemini-flash-lite`, `claude-opus`), or null when it cannot be read. */
export function modelFamily(id: string): string | null {
  return parseVersionedModelId(id)?.family ?? null;
}

export function assertDifferentFamily(extractorModel: string, judgeModel: string): void {
  const extractor = modelFamily(extractorModel);
  const judge = modelFamily(judgeModel);
  if (extractor === null || judge === null) {
    throw new ActionableError({
      goal: 'Check that the relation judge is not the extractor\'s model family',
      problem: `The family of ${extractor === null ? `the extractor ${extractorModel}` : `the judge ${judgeModel}`} cannot be read from its id, so the check cannot pass`,
      location: 'claimMapping/family.assertDifferentFamily',
      nextSteps: ['Use a model id the registry can parse into a family (parseVersionedModelId in lib/ai-client/registry.ts)', 'Or extend that parser for the new id first'],
    });
  }
  if (extractor === judge) {
    throw new ActionableError({
      goal: 'Check that the relation judge is not the extractor\'s model family',
      problem: `The extractor ${extractorModel} and the judge ${judgeModel} are both in family ${judge}; a judge must differ from the model that wrote the claims`,
      location: 'claimMapping/family.assertDifferentFamily',
      nextSteps: ['Point the claims.relation usage id (ai-usages.json) at a model of another family', 'It must be the same model as the step-6 faithfulness judge'],
    });
  }
}
