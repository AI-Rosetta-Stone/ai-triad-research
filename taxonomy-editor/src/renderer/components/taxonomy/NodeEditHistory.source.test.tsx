// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { NodeEditHistory } from './NodeEditHistory';

afterEach(cleanup);

describe('NodeEditHistory: a past-edit review change (t/3564)', () => {
  it('names the source in words, not the stored id', () => {
    const { container } = render(<NodeEditHistory descriptionHistory={[{ date: '2026-12-27', previous: 'a', value: 'b', source: 'reflection_review' }]} />);
    const toggle = container.querySelector('button');
    if (toggle) fireEvent.click(toggle);
    expect(screen.getByText('Past-edit review')).toBeTruthy();
    expect(screen.queryByText('reflection_review')).toBeNull();
  });
});
