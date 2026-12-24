// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * What a reader needs to know about a retired or merged policy (t/3250). A merged policy stays in policy_actions.json with
 * `status: 'merged'` and `merged_into`, because saved debates still name its id: lists leave it out, and anything that counts
 * or looks up an old id counts it under the kept one. Every reader uses these, not its own copy. Pure, browser-safe.
 */

import { getGlobalRecorder } from '../flight-recorder/index.js';

/** The fields the rule reads; PolicyAction and the debate engine's RawPolicy both fit. */
export interface PolicyLifecycle {
  id: string;
  status?: string;
  merged_into?: string;
}

const RETIRED_STATUSES: readonly string[] = ['merged', 'superseded', 'archived'];

/** True for a policy that must not be listed or offered for selection. A missing status is active. */
export function isRetiredPolicy(policy: Pick<PolicyLifecycle, 'status'>): boolean {
  return policy.status !== undefined && RETIRED_STATUSES.includes(policy.status);
}

/**
 * A function from a policy id to the id it now means: `merged_into` followed to the end of the chain. An id the registry
 * does not list is returned as it is. So is an id whose chain is broken (a loop, no `merged_into`, or a target that is not
 * listed), with a WARN: an old count then stays where it was rather than moving to a guess.
 */
export function createPolicyIdResolver(policies: readonly PolicyLifecycle[]): (id: string) => string {
  const byId = new Map(policies.map((p) => [p.id, p]));
  return (id) => {
    const seen = new Set<string>();
    let policy = byId.get(id);
    while (policy?.status === 'merged') {
      seen.add(policy.id);
      const next = policy.merged_into;
      const target = next === undefined ? undefined : byId.get(next);
      if (!target) return broken(id, 'merged_into is missing or names a policy the registry does not list');
      if (seen.has(target.id)) return broken(id, 'the merged_into chain loops');
      policy = target;
    }
    return policy?.id ?? id;
  };
}

function broken(id: string, reason: string): string {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'policy-registry', level: 'warn',
    message: `policy ${id} could not be resolved: ${reason}; kept as it is (t/3250)`,
    data: { policy_id: id, reason },
  });
  return id;
}
