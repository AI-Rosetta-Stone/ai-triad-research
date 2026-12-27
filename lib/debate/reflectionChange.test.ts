// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readReflectionChange } from './reflectionChange.js';

describe('readReflectionChange (t/3552)', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { warn.mockRestore(); });

  it('reads all four fields', () => {
    expect(readReflectionChange({
      change_kind: 'add_condition',
      strength: 'partly_wrong',
      strength_reason: ' AN-4 held against it ',
      scope_changes: { removed: [{ entry: 'all deployments', defeated_by: 'AN-4' }], added: [{ entry: 'high-risk ones' }] },
    }, 'safetyist saf-1')).toEqual({
      change_kind: 'add_condition',
      strength: 'partly_wrong',
      strength_reason: 'AN-4 held against it',
      scope_changes: { removed: [{ entry: 'all deployments', defeated_by: 'AN-4' }], added: [{ entry: 'high-risk ones' }] },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('accepts spaces, hyphens and capitals', () => {
    expect(readReflectionChange({ change_kind: 'More general', strength: 'slightly-improve' }, 'x'))
      .toEqual({ change_kind: 'more_general', strength: 'slightly_improve' });
  });

  it('gives nothing, without a warning, for an edit saved before the fields existed', () => {
    expect(readReflectionChange({ edit_type: 'revise', proposed_label: 'L' }, 'x')).toEqual({});
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves an unknown kind or strength out and warns', () => {
    expect(readReflectionChange({ change_kind: 'rewrite', strength: 3 }, 'safetyist saf-1')).toEqual({});
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('safetyist saf-1');
  });

  it('keeps the readable scope entries and warns about the rest', () => {
    expect(readReflectionChange({ scope_changes: { added: [{ entry: 'audits', shown_by: 'AN-3' }, { part: 'x' }, 'y'] } }, 'x'))
      .toEqual({ scope_changes: { removed: [], added: [{ entry: 'audits', shown_by: 'AN-3' }] } });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps empty lists, but drops the field when either list cannot be read', () => {
    expect(readReflectionChange({ scope_changes: { removed: [], added: [] } }, 'x')).toEqual({ scope_changes: { removed: [], added: [] } });
    expect(readReflectionChange({ scope_changes: { removed: [{}], added: [] } }, 'x')).toEqual({});
    expect(readReflectionChange({ scope_changes: [{ entry: 'audits' }] }, 'x')).toEqual({});
    expect(readReflectionChange({ scope_changes: 'audits' }, 'x')).toEqual({});
  });
});
