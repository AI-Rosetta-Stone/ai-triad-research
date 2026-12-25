// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3245: the question and background built for a debate about one policy.

import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { assertPolicyIsOnlySource, topicFromPolicy } from './policyTopic.js';
import type { LoadedTaxonomy } from './taxonomyLoader.js';

const node = (label: string, policy_id: string, framing: string) => ({ label, graph_attributes: { policy_actions: [{ policy_id, action: 'a', framing }] } });
const taxonomy = {
  policyRegistry: [
    { id: 'pol-001', action: 'Require incident reporting.' },
    { id: 'pol-002', action: 'Report incidents', status: 'merged', merged_into: 'pol-001' },
    { id: 'pol-003', action: 'Old idea', status: 'archived' },
  ],
  accelerationist: { nodes: [node('Light touch', 'pol-002', 'Reporting slows releases.')] },
  safetyist: { nodes: [1, 2, 3, 4, 5].map(i => node(`Safety ${i}`, 'pol-001', 'Regulators learn from incidents.')) },
  skeptic: { nodes: [node('Elsewhere', 'pol-003', 'x')] },
} as unknown as LoadedTaxonomy;

describe('topicFromPolicy', () => {
  it('asks whether to adopt the policy, and lists the ideas that mention it', () => {
    const { policyId, topic, background } = topicFromPolicy(BUILTIN_AI_CONTEXT, taxonomy, 'pol-001');
    expect(policyId).toBe('pol-001');
    expect(topic).toBe('Should we adopt this policy: Require incident reporting?');
    expect(background).toContain('Light touch. Reporting slows releases.');   // cited under the merged id
    expect(background.match(/Safety \d/g)).toHaveLength(4);
    expect(background).not.toContain('Elsewhere');
  });

  it('reads a merged id as the policy it was merged into', () => {
    expect(topicFromPolicy(BUILTIN_AI_CONTEXT, taxonomy, 'pol-002').policyId).toBe('pol-001');
  });

  it.each([['pol-003', 'is retired'], ['pol-999', 'no policy pol-999']])('refuses %s', (id, why) => {
    expect(() => topicFromPolicy(BUILTIN_AI_CONTEXT, taxonomy, id)).toThrow(why);
  });
});

describe('assertPolicyIsOnlySource (t/3314)', () => {
  it('refuses a policy together with another source, naming it', () => {
    expect(() => assertPolicyIsOnlySource({ policyId: 'pol-001', docPath: 'a.md', url: 'https://example.org' })).toThrow(/"docPath" and "url"/);
    expect(() => assertPolicyIsOnlySource({ policyId: 'pol-001', situationId: 'cc-001' })).toThrow(/"situationId"/);
  });
  it('allows a policy alone, and any source without a policy', () => {
    expect(() => assertPolicyIsOnlySource({ policyId: 'pol-001' })).not.toThrow();
    expect(() => assertPolicyIsOnlySource({ docPath: 'a.md' })).not.toThrow();
  });
});
