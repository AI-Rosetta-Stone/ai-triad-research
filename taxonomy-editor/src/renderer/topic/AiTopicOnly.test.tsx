// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { AiTopicOnly } from './AiTopicOnly';
import { renderWithTopic } from './testing';

afterEach(cleanup);

const figures = <AiTopicOnly><p>34 nodes, mostly safetyist</p></AiTopicOnly>;

describe('AiTopicOnly (t/3463)', () => {
  it('shows the AI taxonomy figures on the AI topic', () => {
    renderWithTopic(figures);
    expect(screen.getByText(/34 nodes/)).toBeTruthy();
  });

  it('shows nothing on another topic', () => {
    renderWithTopic(figures, { ...BUILTIN_AI_CONTEXT, id: 'harbour' });
    expect(screen.queryByText(/34 nodes/)).toBeNull();
  });
});
