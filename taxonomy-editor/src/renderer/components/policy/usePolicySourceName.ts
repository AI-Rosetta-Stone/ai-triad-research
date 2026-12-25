// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3325: a debate started from a policy records the policy's id as its source; this is the name to show for it.

import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';

/** The policy's action with its id, or `sourceRef` as it is when it names no listed policy. */
export function usePolicySourceName(sourceRef: string): string {
  const action = useTaxonomyStore(s => s.policyRegistry?.find(p => p.id === sourceRef)?.action);
  return action ? `${action} (${sourceRef})` : sourceRef;
}
