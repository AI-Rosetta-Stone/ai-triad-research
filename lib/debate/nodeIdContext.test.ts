// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2061 (phase 2 slice B1, t/1967; gate t/1944#7): the CONTEXT-SWAP test. The node id and prefix checks must FOLLOW the topic context they are given,
// not the built-in AI camps: a context with other prefixes in another order changes every result, and a context with two camps accepts only those two.
// The characterisation test (nodeIdCharacterisation.test.ts) pins that the built-in AI topic behaves as before; this file proves the read is real.
import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import {
  POV_PREFIXES, nodePovFromId, nodePovFromIdIn, nodeTypeFromIdIn, isNodeOfPovIn, fuzzyCorrectNodeIdIn, sanitizeNodeIdsIn, fuzzyCorrectNodeId, sanitizeNodeIds,
} from './nodeIdUtils.js';
import {
  validateNodeId, validateNodeIdIn, validatePovNodeIdIn, validatePovNodeId, extractPovFromIdIn, extractCategoryFromIdIn, extractPovFromId, extractCategoryFromId,
} from './validateNodeId.js';

/** The built-in manifest with the camps REORDERED and the prefixes CHANGED: skeptic first (prefix 'qsk'), then accelerationist ('qac'), then safetyist ('qsf'). */
function swapped(): ReturnType<typeof createTopicContext> {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  const by = Object.fromEntries(m.camps.map(c => [c.key, c]));
  const prefixes: Record<string, string> = { skeptic: 'qsk', accelerationist: 'qac', safetyist: 'qsf' };
  const order = ['skeptic', 'accelerationist', 'safetyist'];
  m.camps = order.map(k => ({ ...by[k], prefix: prefixes[k] })) as TopicManifest['camps'];
  return createTopicContext(m, { packRoot: '<swap-test>' });
}

/** Two camps only: the accelerationist and the skeptic. */
function twoCamps(): ReturnType<typeof createTopicContext> {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  m.camps = m.camps.filter(c => c.key !== 'safetyist') as TopicManifest['camps'];
  return createTopicContext(m, { packRoot: '<two-camps-test>' });
}

describe('a context with other prefixes in another order drives every result', () => {
  const ctx = swapped();
  it('nodePovFromIdIn and nodeTypeFromIdIn know the new prefixes and no longer know the built-in ones', () => {
    expect(nodePovFromIdIn(ctx, 'qsk-beliefs-001')).toBe('skeptic');
    expect(nodePovFromIdIn(ctx, 'qac-desires-002')).toBe('accelerationist');
    expect(nodeTypeFromIdIn(ctx, 'qsf-intentions-003')).toBe('pov');
    expect(nodePovFromIdIn(ctx, 'acc-beliefs-001')).toBeNull();
    expect(nodeTypeFromIdIn(ctx, 'skp-beliefs-001')).toBeNull();
    expect(nodePovFromIdIn(ctx, 'sit-001')).toBe('situations');
  });
  it('isNodeOfPovIn follows the context', () => {
    expect(isNodeOfPovIn(ctx, 'qsk-beliefs-001', 'skeptic')).toBe(true);
    expect(isNodeOfPovIn(ctx, 'qsk-beliefs-001', 'accelerationist')).toBe(false);
    expect(isNodeOfPovIn(BUILTIN_AI_CONTEXT, 'qsk-beliefs-001', 'skeptic')).toBe(false);
  });
  it('validateNodeIdIn accepts the new prefixes (and returns the prefix as pov), refuses the old ones, and the error lists the new prefixes in the declared order', () => {
    expect(validateNodeIdIn(ctx, 'qsk-beliefs-001')).toEqual({ valid: true, pov: 'qsk', idCategory: 'Beliefs', nodeType: 'pov' });
    expect(validateNodeIdIn(ctx, 'acc-beliefs-001')).toEqual({
      valid: false,
      error: 'Invalid node ID "acc-beliefs-001". Expected format: {qsk|qac|qsf}-{beliefs|desires|intentions}-{NNN}, sit-{NNN}, cc-{NNN}, or pol-{NNN}',
    });
  });
  it('validatePovNodeIdIn names the new prefixes in its non-POV and mismatch errors', () => {
    expect(validatePovNodeIdIn(ctx, 'sit-001', 'Beliefs')).toEqual({
      valid: false,
      error: 'Node ID "sit-001" is a situation ID, not a POV node ID. POV nodes must use format: {qsk|qac|qsf}-{beliefs|desires|intentions}-{NNN}',
    });
    expect(validatePovNodeIdIn(ctx, 'qac-desires-001', 'Beliefs').valid).toBe(false);
    expect(validatePovNodeIdIn(ctx, 'qac-desires-001', 'Desires').valid).toBe(true);
  });
  it('extractPovFromIdIn and extractCategoryFromIdIn follow the context', () => {
    expect(extractPovFromIdIn(ctx, 'qsf-intentions-004')).toBe('qsf');
    expect(extractCategoryFromIdIn(ctx, 'qsf-intentions-004')).toBe('Intentions');
    expect(extractPovFromIdIn(ctx, 'saf-intentions-004')).toBeUndefined();
    expect(extractCategoryFromIdIn(ctx, 'saf-intentions-004')).toBeUndefined();
  });
  it('fuzzyCorrectNodeIdIn strips a hallucinated prefix in front of the NEW camp prefixes only', () => {
    expect(fuzzyCorrectNodeIdIn(ctx, 'sit-qsk-beliefs-040', new Set(['qsk-beliefs-040']))).toBe('qsk-beliefs-040');
    expect(fuzzyCorrectNodeIdIn(ctx, 'pov-qac-beliefs-040', new Set(['qac-beliefs-040']))).toBe('qac-beliefs-040');
    // 'sit-acc-' is not stripped for this topic (acc is not a camp here), and with two known ids sharing the suffix the numeric fallback does not guess
    expect(fuzzyCorrectNodeIdIn(ctx, 'sit-acc-beliefs-040', new Set(['acc-beliefs-040', 'qac-beliefs-040']))).toBeNull();
  });
  it('sanitizeNodeIdsIn corrects with the context', () => {
    const known = new Set(['qsk-beliefs-001']);
    expect(sanitizeNodeIdsIn(ctx, ['qsk-beliefs-001', 'sit-qsk-beliefs-001', 'zzz-9'], known)).toEqual({
      sanitized: ['qsk-beliefs-001', 'qsk-beliefs-001'],
      corrections: [{ from: 'sit-qsk-beliefs-001', to: 'qsk-beliefs-001' }],
      removed: ['zzz-9'],
    });
  });
});

describe('a context with two camps', () => {
  const ctx = twoCamps();
  it('accepts the two camps\' prefixes and refuses the third; the error lists two', () => {
    expect(validateNodeIdIn(ctx, 'acc-beliefs-001').valid).toBe(true);
    expect(validateNodeIdIn(ctx, 'skp-beliefs-001').valid).toBe(true);
    const r = validateNodeIdIn(ctx, 'saf-beliefs-001');
    expect(r.valid).toBe(false);
    expect(r.error).toContain('{acc|skp}-{beliefs|desires|intentions}');
    expect(nodePovFromIdIn(ctx, 'saf-beliefs-001')).toBeNull();
  });
});

describe('the deprecated legacy exports are the built-in AI context, unchanged for their importers', () => {
  it('POV_PREFIXES is the built-in camps in order, with their hyphens', () => {
    expect(Object.entries(POV_PREFIXES)).toEqual(BUILTIN_AI_CONTEXT.camps.map(c => [c.nodePrefix, c.key]));
  });
  it('each legacy function equals its In form given BUILTIN_AI_CONTEXT, on a spread of ids', () => {
    const ids = ['acc-beliefs-001', 'saf-desires-012', 'skp-intentions-100', 'sit-001', 'cc-001', 'pol-001', 'conflict-3', 'xyz-beliefs-001', '', 'acc-beliefs-01'];
    for (const id of ids) {
      expect(nodePovFromId(id)).toBe(nodePovFromIdIn(BUILTIN_AI_CONTEXT, id));
      expect(validateNodeId(id)).toEqual(validateNodeIdIn(BUILTIN_AI_CONTEXT, id));
      expect(extractPovFromId(id)).toBe(extractPovFromIdIn(BUILTIN_AI_CONTEXT, id));
      expect(extractCategoryFromId(id)).toBe(extractCategoryFromIdIn(BUILTIN_AI_CONTEXT, id));
      expect(validatePovNodeId(id, 'Beliefs')).toEqual(validatePovNodeIdIn(BUILTIN_AI_CONTEXT, id, 'Beliefs'));
    }
    const known = new Set(['acc-beliefs-001']);
    expect(fuzzyCorrectNodeId('sit-acc-beliefs-001', known)).toBe(fuzzyCorrectNodeIdIn(BUILTIN_AI_CONTEXT, 'sit-acc-beliefs-001', known));
    expect(sanitizeNodeIds(['sit-acc-beliefs-001', 'q'], known)).toEqual(sanitizeNodeIdsIn(BUILTIN_AI_CONTEXT, ['sit-acc-beliefs-001', 'q'], known));
  });
});

describe('the hallucinated-prefix patterns are anchored at the start of the id (RefactorerComplex survivors, t/2061)', () => {
  // two ids share the numeric suffix, so the suffix fallback cannot guess; only the prefix rewrite could correct the id
  const known = new Set(['xacc-beliefs-001', 'other-001']);
  it('"xsit-acc-beliefs-001" and "xpov-acc-beliefs-001" are not rewritten (the pattern must start at the first character)', () => {
    expect(fuzzyCorrectNodeIdIn(BUILTIN_AI_CONTEXT, 'xsit-acc-beliefs-001', known)).toBeNull();
    expect(fuzzyCorrectNodeIdIn(BUILTIN_AI_CONTEXT, 'xpov-acc-beliefs-001', known)).toBeNull();
  });
  it('the same ids at the start ARE rewritten', () => {
    const k = new Set(['acc-beliefs-001', 'other-001']);
    expect(fuzzyCorrectNodeIdIn(BUILTIN_AI_CONTEXT, 'sit-acc-beliefs-001', k)).toBe('acc-beliefs-001');
    expect(fuzzyCorrectNodeIdIn(BUILTIN_AI_CONTEXT, 'pov-acc-beliefs-001', k)).toBe('acc-beliefs-001');
  });
});
