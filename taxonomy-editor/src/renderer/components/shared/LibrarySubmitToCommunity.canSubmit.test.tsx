// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2467 (Quality #7818 test-gap): a row `canSubmit` refuses shows no Submit action at all; a row it allows, or no `canSubmit`, still does.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
import { SubmitToCommunityProvider, SubmitToCommunityControl } from './LibrarySubmitToCommunity';

function renderControl(variant: 'row' | 'menu', canSubmit?: (row: unknown) => boolean) {
  return render(
    <SubmitToCommunityProvider<{ id: string }> enabled isAdmin={false} anonymous={false} getTitle={r => r.id} onSubmit={vi.fn()} toast={vi.fn()}>
      <SubmitToCommunityControl row={{ id: 'd1' }} variant={variant} canSubmit={canSubmit} />
    </SubmitToCommunityProvider>,
  );
}

describe('SubmitToCommunityControl canSubmit (t/2467)', () => {
  it.each(['row', 'menu'] as const)('renders nothing in the %s variant when canSubmit returns false', (variant) => {
    renderControl(variant, () => false);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('passes the row to canSubmit', () => {
    const canSubmit = vi.fn(() => false);
    renderControl('row', canSubmit);
    expect(canSubmit).toHaveBeenCalledWith({ id: 'd1' });
  });

  it.each(['row', 'menu'] as const)('renders the action in the %s variant when canSubmit returns true', (variant) => {
    renderControl(variant, () => true);
    expect(screen.getByRole(variant === 'menu' ? 'menuitem' : 'button')).toBeTruthy();
  });

  it('renders the action when there is no canSubmit', () => {
    renderControl('row');
    expect(screen.getByRole('button')).toBeTruthy();
  });
});
