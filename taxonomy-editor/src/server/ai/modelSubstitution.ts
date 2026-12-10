// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1769: a request served by a different model than it named must say so in the log. Its own module (not generationContext.ts)
// so the many route tests that mock generationContext keep working.
import { log } from '../logger.js';

/** t/1769: one WARN when the model a request is served by is not the model it named. Fields: the requested id, the served id and the reason
 *  (the policy or the mechanism). Ids are registry model names, never keys or prompt text. A no-op when nothing was substituted. */
export function warnModelSubstitution(requested: string | undefined, served: string | undefined, reason: 'free-tier-pinned-model' | 'served-model-differs', tierLevel: string): boolean {
  if (!requested || !served || requested === served) return false;
  log.api.warn({ component: 'ai-generate', event: 'model-substituted', requested_model: requested, served_model: served, reason, tier_level: tierLevel },
    `model substituted: requested ${requested}, served ${served} (${reason})`);
  return true;
}
