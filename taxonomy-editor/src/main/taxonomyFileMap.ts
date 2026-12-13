// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The desktop's taxonomy file map from a topic context (t/1971, phase 2 of the platform separation). Pure, no I/O: file
// NAMES only. The directory is the active data root's (a context's pack root is not a data directory, and the built-in
// context's is the sentinel '<built-in>'), so fileIO joins each name with it.

import { ActionableError } from '../../../lib/debate/errors.js';
import type { TopicContext } from '../../../lib/topic/index.js';

/** Camp key -> taxonomy file name, in the topic's declared order, then 'situations' -> its file name. */
export function taxonomyFileMapOf(ctx: TopicContext): Record<string, string> {
  return { ...Object.fromEntries(ctx.camps.map((c) => [c.key, c.taxonomyFile])), situations: ctx.manifest.situations.file };
}

/** The refusal for a key that is not one of the topic's camps (same text as before the map moved to the context). */
export function unknownPovError(fileMap: Record<string, string>, pov: string, location: string): ActionableError {
  return new ActionableError({
    goal: 'Resolve taxonomy POV directory',
    problem: `Unknown POV: "${pov}"`,
    location,
    nextSteps: [
      `Use one of the known POV keys: ${Object.keys(fileMap).join(', ')}`,
      'Check the renderer is passing the correct POV identifier',
    ],
  });
}
