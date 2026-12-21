// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { ActionableError } from '@lib/debate/errors';

/** Fail before a topic can write a camp entry that disagrees with the bound topic or overwrites a store member (t/2674). */
export function assertCampKeys(campKeys: readonly string[], expected: readonly string[], state: object): void {
  if (campKeys.length !== expected.length || campKeys.some((key, i) => key !== expected[i])) {
    throw new ActionableError({
      goal: 'Initialize the taxonomy store camps',
      problem: `The camp keys supplied to setCampKeys do not match the bound document topic (supplied: ${campKeys.join(', ')}; bound: ${expected.join(', ')})`,
      location: 'src/renderer/hooks/useTaxonomyStore/campKeySetup.ts assertCampKeys',
      nextSteps: ['Call setCampKeys with the bound document topic\'s campKeys immediately after bindDocumentTopic.'],
      code: 'taxonomy_store_topic_mismatch',
    });
  }
  for (const key of campKeys) {
    if (key in state) {
      throw new ActionableError({
        goal: 'Initialize the taxonomy store camps without overwriting store members',
        problem: `Camp key '${key}' collides with an existing taxonomy-store property`,
        location: 'src/renderer/hooks/useTaxonomyStore/campKeySetup.ts assertCampKeys',
        nextSteps: ['Rename the camp key in the topic manifest before loading this topic. No camp entry was written.'],
        code: 'taxonomy_store_camp_key_collision',
      });
    }
  }
}
