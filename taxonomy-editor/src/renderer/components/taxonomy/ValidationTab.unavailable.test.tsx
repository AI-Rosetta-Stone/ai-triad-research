// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2602 (Quality): when the store says the golden set is unavailable (the web build), the tab shows the one desktop-only note and none of the review UI.
import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';

vi.mock('@bridge', () => ({ api: { readResearchFile: vi.fn().mockResolvedValue(null), writeResearchFile: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { ValidationTab } from './ValidationTab';
import { useValidationStore } from '../../hooks/useValidationStore';

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); useValidationStore.setState({ loaded: true, loading: false, unavailable: false, claims: [] }); });

describe('ValidationTab desktop-only note (t/2602)', () => {
  it('shows the note, and not the review UI, when the golden set is unavailable', () => {
    useValidationStore.setState({ unavailable: true });
    const { container } = renderWithTopic(<ValidationTab />);
    expect(screen.getByText('Validation is available in the desktop app only.')).toBeTruthy();
    expect(container.querySelector('.validation-tab')).toBeNull();
  });

  it('shows the review UI and no note when it is available', () => {
    const { container } = renderWithTopic(<ValidationTab />);
    expect(screen.queryByText('Validation is available in the desktop app only.')).toBeNull();
    expect(container.querySelector('.validation-tab')).not.toBeNull();
  });
});
