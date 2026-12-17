// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1515 (Design t/1515#14): the brief-timeout dialog uses the shared ModelPicker (its own Refresh, its own styling) instead of two bare selects.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../hooks/useTaxonomyStore', () => ({ backendForModelWithFallback: (m: string) => (m.startsWith('gemini') ? 'gemini' : 'claude') }));
vi.mock('../shared/useDialog', () => ({ useDialog: () => ({ dialogRef: { current: null }, titleId: 'btd-title' }) }));
vi.mock('../shared/ModelPicker', () => ({
  ModelPicker: (p: { idPrefix: string; family: string; model: string; onFamilyChange: (f: string) => void; onModelChange: (m: string) => void }) => (
    <div data-testid="picker" data-prefix={p.idPrefix} data-family={p.family} data-model={p.model}>
      <button type="button" onClick={() => { p.onFamilyChange('gemini'); p.onModelChange('gemini-3.5-pro'); }}>pick-gemini</button>
    </div>
  ),
}));

import { BriefTimeoutDialog } from './BriefTimeoutDialog';

const base = { speakerLabel: 'Skeptic', totalAttempts: 2, currentModel: 'claude-sonnet-5', onRetry: vi.fn(), onAbort: vi.fn() };

describe('BriefTimeoutDialog (t/1515)', () => {
  it('renders the shared picker seeded from the current model', () => {
    render(<BriefTimeoutDialog {...base} />);
    const p = screen.getByTestId('picker');
    expect(p).toHaveAttribute('data-family', 'claude');
    expect(p).toHaveAttribute('data-model', 'claude-sonnet-5');
    expect(p).toHaveAttribute('data-prefix', 'brief-timeout');
  });

  it('retries with the model chosen in the picker', () => {
    const onRetry = vi.fn();
    render(<BriefTimeoutDialog {...base} onRetry={onRetry} />);
    fireEvent.click(screen.getByText('pick-gemini'));
    fireEvent.click(screen.getByRole('button', { name: 'Retry with this model' }));
    expect(onRetry).toHaveBeenCalledWith('gemini-3.5-pro');
  });

  it('aborts from the Abort button', () => {
    const onAbort = vi.fn();
    render(<BriefTimeoutDialog {...base} onAbort={onAbort} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abort debate' }));
    expect(onAbort).toHaveBeenCalled();
  });
});
