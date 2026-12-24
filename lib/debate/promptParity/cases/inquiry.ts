// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for inquiry (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import { inquirySynthesisPrompt, formatGroundingContext } from '../../prompts/inquiry.js';
import { CAMPS, TOPIC } from '../scenario.js';

const NODES = {
  accelerationist: [{ nodeId: 'acc-beliefs-001', label: 'Rapid Innovation' }, { nodeId: 'acc-desires-001', label: 'Open Development' }],
  safetyist: [{ nodeId: 'saf-beliefs-001', label: 'Catastrophic Risk Is Real' }],
  skeptic: [{ nodeId: 'skp-intentions-001', label: 'Wait For Evidence' }],
};
const HIGHLIGHTS = 'Prometheus: AI will drive growth.\nSentinel: Safety must come first.\nCassandra: Both sides oversimplify.';
const AN_SUMMARY = '3 claims, 2 attacks, 1 support. Strongest: Sentinel claim 2.';
const grounding = formatGroundingContext(NODES);

export const cases: CaseMap = {
  'inquiry.inquirySynthesisPrompt@asked-as-debated': () => inquirySynthesisPrompt(BUILTIN_AI_CONTEXT, TOPIC, HIGHLIGHTS, AN_SUMMARY, grounding),
  'inquiry.inquirySynthesisPrompt@rewritten-topic': () => inquirySynthesisPrompt(BUILTIN_AI_CONTEXT, TOPIC, HIGHLIGHTS, AN_SUMMARY, grounding, 'Should the federal government license frontier AI models?'),
  'inquiry.formatGroundingContext@nodes': () => formatGroundingContext(NODES),
  'inquiry.formatGroundingContext@low-coverage': () => formatGroundingContext(NODES, { safetyist: { lowCoverage: true }, skeptic: { lowCoverage: false } }),
  'inquiry.formatGroundingContext@empty': () => formatGroundingContext({}),
  ...Object.fromEntries(CAMPS.map(c => [`inquiry.formatGroundingContext@only-${c}`, () => formatGroundingContext({ [c]: NODES[c] })])),
};
export const excluded: Record<string, string> = {};
