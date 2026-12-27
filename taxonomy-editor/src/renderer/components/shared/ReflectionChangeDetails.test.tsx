// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// @vitest-environment jsdom

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { ReflectionChangeDetails } from './ReflectionChangeDetails';

afterEach(cleanup);

describe('ReflectionChangeDetails (t/3567)', () => {
  it('shows nothing for an old-instructions edit', () => {
    const { container } = render(<ReflectionChangeDetails change={{}} scoped={false} />);
    expect(container.textContent).toBe('');
  });

  it('says a missing kind or strength is not stated under the new instructions', () => {
    const { container } = render(<ReflectionChangeDetails change={{}} scoped />);
    expect(container.textContent).toContain('Kind of change: not stated');
    expect(container.textContent).toContain('Strength: not stated');
  });

  it('shows the kind, strength, reason, removed and added entries and the mismatches', () => {
    render(<ReflectionChangeDetails
      scoped
      mismatches={['reword, but it changes what the node covers', 'more_specific removes a part, but the strength is slightly_improve']}
      change={{
        change_kind: 'add_condition', strength: 'partly_wrong', strength_reason: 'S13 was conceded.',
        scope_changes: { removed: [{ entry: 'open weights', defeated_by: 'S13' }], added: [{ entry: 'audited release', shown_by: 'S15' }] },
      }}
    />);
    expect(screen.getByText('Add a condition')).toBeTruthy();
    expect(screen.getByText('S13 was conceded.')).toBeTruthy();
    expect(screen.getByText('Removes: open weights (defeated by S13)')).toBeTruthy();
    expect(screen.getByText('Adds: audited release (shown by S15)')).toBeTruthy();
    const note = screen.getByRole('note').textContent;
    expect(note).toContain('“Reword”, but it changes what the item covers');
    expect(note).toContain('“Make more specific” removes a part, but the strength is “Could be slightly improved”');
  });
});
