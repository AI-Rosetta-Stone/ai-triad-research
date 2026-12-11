// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2061 (phase 2 slice B1, t/1967; gate t/1944#7): CHARACTERISATION of the node id and prefix checks BEFORE they read the camp prefixes from the
// topic context. It pins what the code PRODUCES for the built-in AI topic (three camps): results, their order, and the exact error text. It passes on
// the original code and must pass unchanged after the change. Baselines that already cover this code: none (the phase 0 prompt parity and
// taxonomy-load baselines do not call these functions), so this file is the net for them.
import { describe, it, expect } from 'vitest';
import {
  POV_PREFIXES, SITUATION_PREFIX, CONFLICT_PREFIX, CATEGORY_SLUGS,
  nodePovFromId, nodeTypeFromId, isNodeOfPov, isSituationId, fuzzyCorrectNodeId, sanitizeNodeIds,
} from './nodeIdUtils.js';
import { validateNodeId, validatePovNodeId, extractPovFromId, extractCategoryFromId } from './validateNodeId.js';

const CAMPS: [prefix: string, pov: string][] = [['acc', 'accelerationist'], ['saf', 'safetyist'], ['skp', 'skeptic']];

describe('nodeIdUtils constants', () => {
  it('POV_PREFIXES maps each prefix (with its hyphen) to its camp, in the declared order', () => {
    expect(Object.entries(POV_PREFIXES)).toEqual([['acc-', 'accelerationist'], ['saf-', 'safetyist'], ['skp-', 'skeptic']]);
  });
  it('the situation, conflict and category constants', () => {
    expect(SITUATION_PREFIX).toBe('sit-');
    expect(CONFLICT_PREFIX).toBe('conflict-');
    expect(Object.entries(CATEGORY_SLUGS)).toEqual([['desires', 'Desires'], ['beliefs', 'Beliefs'], ['intentions', 'Intentions']]);
  });
});

describe('nodePovFromId, nodeTypeFromId, isNodeOfPov, isSituationId', () => {
  it.each(CAMPS)('a %s- id belongs to its camp and is a pov node', (prefix, pov) => {
    const id = `${prefix}-beliefs-007`;
    expect(nodePovFromId(id)).toBe(pov);
    expect(nodeTypeFromId(id)).toBe('pov');
    expect(isNodeOfPov(id, pov)).toBe(true);
    for (const [, other] of CAMPS.filter(([, p]) => p !== pov)) expect(isNodeOfPov(id, other)).toBe(false);
  });
  it('situation and conflict ids have their own results', () => {
    expect(nodePovFromId('sit-001')).toBe('situations');
    expect(nodeTypeFromId('sit-001')).toBe('situation');
    expect(isSituationId('sit-001')).toBe(true);
    expect(nodePovFromId('conflict-12')).toBe('conflicts');
    expect(nodeTypeFromId('conflict-12')).toBe('conflict');
  });
  it('anything else (cc-, pol-, a prefix without its hyphen, empty, upper case) is null', () => {
    for (const id of ['cc-001', 'pol-001', 'acc', 'accx-beliefs-001', 'ACC-beliefs-001', '', 'xacc-beliefs-001']) {
      expect(nodePovFromId(id)).toBeNull();
      expect(nodeTypeFromId(id)).toBeNull();
    }
    expect(isSituationId('cc-001')).toBe(false);
  });
  it('detection is by prefix only: the rest of the id is not checked', () => {
    expect(nodePovFromId('acc-anything at all')).toBe('accelerationist');
    expect(nodeTypeFromId('skp-')).toBe('pov');
  });
});

describe('fuzzyCorrectNodeId strips hallucinated prefixes in front of each camp prefix', () => {
  it.each(CAMPS)('sit-%s-NNN and pov-%s-NNN correct to the %s id when it is known', (prefix) => {
    const known = new Set([`${prefix}-beliefs-040`, 'cc-040x']);
    expect(fuzzyCorrectNodeId(`sit-${prefix}-beliefs-040`, known)).toBe(`${prefix}-beliefs-040`);
    expect(fuzzyCorrectNodeId(`pov-${prefix}-beliefs-040`, known)).toBe(`${prefix}-beliefs-040`);
  });
  it('the non-camp rewrites keep working: sit-cc, cc-sit, pov-cc, sit-pol, pol-sit', () => {
    expect(fuzzyCorrectNodeId('sit-cc-040', new Set(['cc-040']))).toBe('cc-040');
    expect(fuzzyCorrectNodeId('cc-sit-051', new Set(['sit-051']))).toBe('sit-051');
    expect(fuzzyCorrectNodeId('pov-cc-040', new Set(['cc-040']))).toBe('cc-040');
    expect(fuzzyCorrectNodeId('sit-pol-123', new Set(['pol-123']))).toBe('pol-123');
    expect(fuzzyCorrectNodeId('pol-sit-001', new Set(['sit-001']))).toBe('sit-001');
  });
  it('a prefix that is not one of the camps is not stripped; the numeric-suffix fallback still applies when it is unique', () => {
    expect(fuzzyCorrectNodeId('sit-xyz-beliefs-040', new Set(['xyz-beliefs-040']))).toBe('xyz-beliefs-040');
    expect(fuzzyCorrectNodeId('pov-xyz-040', new Set(['abc-040', 'def-041']))).toBe('abc-040'); // the unique numeric suffix
    expect(fuzzyCorrectNodeId('pov-xyz-040', new Set(['abc-040', 'def-040']))).toBeNull(); // two candidates: no guess
  });
  it('sanitizeNodeIds keeps known ids, corrects a camp-prefixed hallucination, and removes the rest', () => {
    const known = new Set(['acc-beliefs-001', 'saf-desires-002']);
    expect(sanitizeNodeIds(['acc-beliefs-001', 'sit-saf-desires-002', 'nope-9'], known)).toEqual({
      sanitized: ['acc-beliefs-001', 'saf-desires-002'],
      corrections: [{ from: 'sit-saf-desires-002', to: 'saf-desires-002' }],
      removed: ['nope-9'],
    });
  });
});

describe('validateNodeId', () => {
  it.each(CAMPS)('a %s id is a valid pov node: prefix, category and type', (prefix) => {
    expect(validateNodeId(`${prefix}-beliefs-001`)).toEqual({ valid: true, pov: prefix, idCategory: 'Beliefs', nodeType: 'pov' });
    expect(validateNodeId(`${prefix}-desires-012`)).toEqual({ valid: true, pov: prefix, idCategory: 'Desires', nodeType: 'pov' });
    expect(validateNodeId(`${prefix}-intentions-1000`)).toEqual({ valid: true, pov: prefix, idCategory: 'Intentions', nodeType: 'pov' });
  });
  it('sit-, cc- and pol- ids are valid with their own node types', () => {
    expect(validateNodeId('sit-142')).toEqual({ valid: true, nodeType: 'situation' });
    expect(validateNodeId('cc-121')).toEqual({ valid: true, nodeType: 'cross-cutting' });
    expect(validateNodeId('pol-093')).toEqual({ valid: true, nodeType: 'policy' });
  });
  it('the error text names the camp prefixes in their order and the other id formats, byte for byte', () => {
    expect(validateNodeId('xyz-beliefs-001')).toEqual({
      valid: false,
      error: 'Invalid node ID "xyz-beliefs-001". Expected format: {acc|saf|skp}-{beliefs|desires|intentions}-{NNN}, sit-{NNN}, cc-{NNN}, or pol-{NNN}',
    });
  });
  it('not valid: a short number, an unknown camp, an unknown category, upper case, a missing part', () => {
    for (const id of ['acc-beliefs-01', 'xxx-beliefs-001', 'acc-goals-001', 'ACC-beliefs-001', 'acc-beliefs', 'acc-beliefs-001-x', 'sit-01']) {
      expect(validateNodeId(id).valid).toBe(false);
    }
  });
  it('an empty or non-string id has its own message', () => {
    expect(validateNodeId('')).toEqual({ valid: false, error: 'Node ID is empty or not a string' });
    expect(validateNodeId(undefined as never)).toEqual({ valid: false, error: 'Node ID is empty or not a string' });
  });
});

describe('validatePovNodeId, extractPovFromId, extractCategoryFromId', () => {
  it('a matching category passes; a mismatch and a non-pov id fail with their exact text', () => {
    expect(validatePovNodeId('saf-desires-002', 'Desires')).toEqual({ valid: true, pov: 'saf', idCategory: 'Desires', nodeType: 'pov' });
    expect(validatePovNodeId('saf-desires-002', 'Beliefs')).toEqual({
      valid: false,
      error: 'Category mismatch: node ID "saf-desires-002" has category "Desires" but node.category is "Beliefs". Expected ID to contain "-beliefs-"',
    });
    expect(validatePovNodeId('sit-002', 'Beliefs')).toEqual({
      valid: false,
      error: 'Node ID "sit-002" is a situation ID, not a POV node ID. POV nodes must use format: {acc|saf|skp}-{beliefs|desires|intentions}-{NNN}',
    });
  });
  it.each(CAMPS)('extractPovFromId and extractCategoryFromId read a %s id', (prefix) => {
    expect(extractPovFromId(`${prefix}-intentions-004`)).toBe(prefix);
    expect(extractCategoryFromId(`${prefix}-intentions-004`)).toBe('Intentions');
  });
  it('they return undefined for a non-pov or malformed id', () => {
    for (const id of ['sit-001', 'cc-001', 'xxx-beliefs-001', 'acc-beliefs-01', '']) {
      expect(extractPovFromId(id)).toBeUndefined();
      expect(extractCategoryFromId(id)).toBeUndefined();
    }
  });
});
