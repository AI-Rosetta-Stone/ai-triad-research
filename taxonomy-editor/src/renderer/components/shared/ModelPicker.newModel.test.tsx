// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3375 (D-282): an accepted new model goes to the top of its family's list (t/3374); switching to the family still picks the default.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@bridge', () => ({ api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const { MODELS_BY_BACKEND } = await import('../../hooks/useTaxonomyStore/slices/settingsSlice');
const { ModelPicker } = await import('./ModelPicker');

describe('ModelPicker after a new model is accepted (t/3375)', () => {
  it('switching to Gemini gives gemini-3.5-flash-lite, not the new model at the top', () => {
    MODELS_BY_BACKEND.gemini.unshift({ value: 'gemini-9-new', label: 'Gemini 9 (new)' });
    const onModelChange = vi.fn();
    render(<ModelPicker idPrefix="new" family="claude" model="claude-sonnet-4-6" onFamilyChange={vi.fn()} onModelChange={onModelChange} />);
    fireEvent.change(screen.getByLabelText('Model family'), { target: { value: 'gemini' } });
    expect(onModelChange).toHaveBeenCalledWith('gemini-3.5-flash-lite');
  });
});
