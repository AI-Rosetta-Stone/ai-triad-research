// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3236: what a saved turn may carry as a policy citation.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { savedPolicyRefs } from './policySelect.js';

const known = ['pol-001', 'pol-002'];
const statement = 'Regulators should require audits. Voluntary pledges have "failed"  before.';
const quote = 'Regulators should require audits.';
/** As the model returns it, and as it is saved. */
const cite = (policy_id: string, extra: object = {}) => ({ policy_id, relevance: 'r', quote, ...extra });
const saved = (policy_id: string) => ({ policy_id, relevance: 'r' });

describe('savedPolicyRefs', () => {
  afterEach(() => vi.restoreAllMocks());
  const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  it('drops unknown and empty ids, in both ref shapes, and warns', () => {
    const warn = quiet();
    expect(savedPolicyRefs([cite('pol-001'), cite('<id from the list>')], known, 'a', statement)).toEqual([saved('pol-001')]);
    expect(savedPolicyRefs(['pol-998'], known, 'a', statement)).toBeUndefined();
    expect(savedPolicyRefs([cite('pol-999')], known, 'a', statement)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pol-999'));
  });

  it('keeps the ids, and says so, when no list is loaded', () => {
    const warn = quiet();
    expect(savedPolicyRefs([cite('pol-999')], undefined, 'a', statement)).toEqual([saved('pol-999')]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('were not checked'));
  });

  it('saves only policy_id and relevance', () => {
    expect(savedPolicyRefs([cite('pol-001', { stance: 'conditional', condition: 'audits first', extra: 1 })], known, 'a', statement)).toEqual([saved('pol-001')]);
    expect(savedPolicyRefs([], known, 'a', statement)).toBeUndefined();
  });

  it('drops an entry with no quote, or a quote that is not in the statement, and warns', () => {
    const warn = quiet();
    expect(savedPolicyRefs([cite('pol-001', { quote: 'Regulators should ban audits.' }), 'pol-002', cite('pol-002', { quote: '  ' })], known, 'a', statement)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Regulators should ban audits.'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('it has no quote'));
  });

  it('forgives spacing and quote marks in a quote, and nothing else', () => {
    quiet();
    const loose = cite('pol-001', { quote: '\u201cVoluntary pledges have failed before.\u201d' });
    expect(savedPolicyRefs([loose], known, 'a', statement)).toEqual([saved('pol-001')]);
    expect(savedPolicyRefs([cite('pol-001', { quote: 'voluntary pledges have failed before.' })], known, 'a', statement)).toBeUndefined();
  });
});
