// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3245: a debate about one policy from the registry: the question to debate, and the ideas that mention it as background. */

import { createPolicyIdResolver, isRetiredPolicy } from '../policy/mergedPolicies.js';
import type { CampSlice } from './campSlice.js';
import { campEntries, type CampSource } from './campAccessors.js';
import type { PovNode } from './taxonomyTypes.js';
import { ActionableError } from './errors.js';
import type { PolicyRef } from './taxonomyContext.js';


/** Ideas listed per camp; the background is context for the debaters, not the whole list. */
const IDEAS_PER_CAMP = 4;

export interface PolicyTopicText { policyId: string; topic: string; background: string }

/** t/3314: another source would replace the policy as the debate's source and keep its background. */
export function assertPolicyIsOnlySource(config: { policyId?: string; docPath?: string; url?: string; situationId?: string }): void {
  const others = (['docPath', 'url', 'situationId'] as const).filter(k => config[k]);
  if (!config.policyId || others.length === 0) return;
  throw new ActionableError({
    goal: 'Start a debate from a policy',
    problem: `"policyId" is given together with ${others.map(k => `"${k}"`).join(' and ')}`,
    location: 'lib/debate/policyTopic.ts assertPolicyIsOnlySource',
    nextSteps: ['Keep one source in the config: "policyId", or "docPath", "url" or "situationId".'],
  });
}

/** A merged id is read as the policy it was merged into. An unknown or retired one is refused. */
export function topicFromPolicy(camps: CampSlice, taxonomy: CampSource<PovNode> & { policyRegistry: readonly PolicyRef[] }, policyId: string): PolicyTopicText {
  const registry: readonly PolicyRef[] = taxonomy.policyRegistry;
  const current = createPolicyIdResolver(registry);
  const id = current(policyId);
  const policy = registry.find(p => p.id === id);
  if (!policy || isRetiredPolicy(policy)) {
    throw new ActionableError({
      goal: 'Start a debate from a policy',
      problem: policy ? `policy ${policyId} is retired (${policy.status})` : `no policy ${policyId} is in this topic's registry`,
      location: 'lib/debate/policyTopic.ts topicFromPolicy',
      nextSteps: ['Give the id of a listed, active policy (pol-NNN) from the policy registry.'],
    });
  }
  const lines = campEntries<PovNode>(taxonomy).flatMap(({ key, nodes }) => {
    const label = camps.camps.find(c => c.key === key)?.label ?? key;
    return nodes
      .flatMap(node => (node.graph_attributes?.policy_actions ?? [])
        .filter(a => a.policy_id !== undefined && current(a.policy_id) === id)
        .slice(0, 1)
        .map(a => `- ${label}: ${node.label}. ${a.framing}`))
      .slice(0, IDEAS_PER_CAMP);
  });
  return {
    policyId: id,
    topic: `Should we adopt this policy: ${policy.action.replace(/[.\s]+$/, '')}?`,
    // "Mention", not "support": an idea can name a policy in order to oppose it (t/3170).
    background: lines.length > 0 ? `Ideas in the taxonomy that mention this policy:\n${lines.join('\n')}` : '',
  };
}
