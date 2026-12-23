// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3032: the camp mark comes from the topic, so Skeptic reads 'skp' and never a slice of its key.

import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { useCampShort } from './campOptions';

function Marks({ ids }: { ids: string[] }) {
  const campShort = useCampShort();
  return <p data-testid="marks">{ids.map(campShort).join(' ')}</p>;
}

describe('useCampShort (t/3032)', () => {
  it('reads the mark from the topic by key or prefix, and keeps the first letters of anything else', () => {
    renderWithTopic(<Marks ids={['accelerationist', 'safetyist', 'skeptic', 'skp', 'situations']} />);
    expect(screen.getByTestId('marks').textContent).toBe('acc saf skp skp sit');
  });
});
