// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderWithTopic } from '../../topic/testing';
import { DraftTestIntro } from './DraftTestIntro';

afterEach(cleanup);

describe('DraftTestIntro (t/4004)', () => {
  it('says what the test does, one line per critic, and that they are AI', () => {
    renderWithTopic(<DraftTestIntro />);
    expect(screen.getByRole('heading', { name: 'Find the weak points in your draft before others do' })).toBeTruthy();
    expect(screen.getByText(/^Three AI critics with different views read your draft/)).toBeTruthy();
    const lines = screen.getAllByRole('listitem');
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.querySelector('span')?.textContent).toBeTruthy();
    expect(screen.getByText('They are AI, not people. They can miss things and they can be wrong.')).toBeTruthy();
  });
});
