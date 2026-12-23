// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2849: the COMMIT branch of checkDirectiveContentCompliance (split out of turnValidator.test.ts, which is at its line limit).

import { describe, it, expect } from 'vitest';
import { checkDirectiveContentCompliance } from './turnValidator.js';

describe('checkDirectiveContentCompliance: COMMIT branch (t/2849)', () => {
  const commit = { move: 'COMMIT', text: 'Your first paragraph MUST state three things in three sentences: "I concede [X]." "I still hold [Y]." "I would change if [Z]."', isTargeted: true };

  it('passes when paragraph 1 has all three parts', () => {
    const r = checkDirectiveContentCompliance('I concede that open weights widen the audit surface. I still hold that licensing entrenches incumbents. I would change if audited licensees showed lower incident rates.\n\nThe argument follows.', commit);
    expect(r.compliant).toBe(true);
    expect(r.matched_terms).toBe(3);
  });
  it('names each missing part in the repair hint', () => {
    const r = checkDirectiveContentCompliance('I still hold that licensing entrenches incumbents.\n\nElaboration.', commit);
    expect(r.compliant).toBe(false);
    expect(r.repair_hint).toContain('"I concede [X]."');
    expect(r.repair_hint).toContain('"I would change if [Z]."');
    expect(r.repair_hint).not.toContain('missing: "I concede [X]." "I still hold');
    expect(r.matched_terms).toBe(1);
  });
  it('no longer passes on keyword overlap with the format instruction alone', () => {
    // 'first', 'paragraph', 'state', 'three' are all in the directive text; none of the three required parts is present.
    const r = checkDirectiveContentCompliance('This first paragraph states the three things I want the reader to see about the position.\n\nElaboration.', commit);
    expect(r.compliant).toBe(false);
  });
  it('accepts "I would revise" and "I hold" variants', () => {
    const r = checkDirectiveContentCompliance('I concede the cost point. I hold the safety point. I would revise my view if the audit data differed.', commit);
    expect(r.compliant).toBe(true);
  });
});

describe('COMMIT branch and isTargeted (t/2849, Quality on #8300)', () => {
  const base = { move: 'COMMIT', text: 'Your first paragraph MUST state three things.' };
  const onlyHold = 'I still hold that licensing entrenches incumbents.\n\nElaboration.';

  it('a targeted COMMIT needs all three parts', () => {
    expect(checkDirectiveContentCompliance(onlyHold, { ...base, isTargeted: true }).compliant).toBe(false);
  });
  it('an unspecified isTargeted counts as targeted, as the generic path does', () => {
    expect(checkDirectiveContentCompliance(onlyHold, base).compliant).toBe(false);
  });
  it('a COMMIT aimed at another seat passes with one of the three parts', () => {
    const r = checkDirectiveContentCompliance(onlyHold, { ...base, isTargeted: false });
    expect(r.compliant).toBe(true);
    expect(r.matched_terms).toBe(1);
  });
  it('a COMMIT aimed at another seat still fails when none of the three parts is there', () => {
    const r = checkDirectiveContentCompliance('This paragraph states some things I want the reader to see.\n\nElaboration.', { ...base, isTargeted: false });
    expect(r.compliant).toBe(false);
    expect(r.matched_terms).toBe(0);
    expect(r.repair_hint).toContain('does not acknowledge');
    expect(r.repair_hint).toContain('aimed at another seat');
    expect(r.repair_hint).not.toContain('must state three things');
  });
});
