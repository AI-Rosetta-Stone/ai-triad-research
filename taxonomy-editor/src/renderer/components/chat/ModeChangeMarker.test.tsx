// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ModeChangeMarker, isModeChangeMarker } from './ModeChangeMarker';
import { MODE_CHANGE_KIND, type ChatEntry } from '../../types/chat';

const marker: ChatEntry = {
  id: 'm1', timestamp: '2026-12-17T00:00:00Z', speaker: 'system', content: 'Mode changed to Inform',
  taxonomy_refs: [], metadata: { kind: MODE_CHANGE_KIND, from: 'brainstorm', to: 'inform' },
};

describe('ModeChangeMarker (t/2450)', () => {
  it('recognises only system entries of the mode-change kind', () => {
    expect(isModeChangeMarker(marker)).toBe(true);
    expect(isModeChangeMarker({ ...marker, metadata: undefined })).toBe(false);
    expect(isModeChangeMarker({ ...marker, speaker: 'user' })).toBe(false);
  });

  it('renders the saved text as a separator carrying the target mode', () => {
    render(<ModeChangeMarker entry={marker} />);
    const sep = screen.getByRole('separator', { name: 'Mode changed to Inform' });
    expect(sep.getAttribute('data-mode')).toBe('inform');
    expect(screen.getByText('Mode changed to Inform')).toBeTruthy();
  });
});
