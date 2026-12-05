// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1209: the AI-generated note is visible text (not only a title tooltip) under each 'Strongest objection' label.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AiGeneratedNote, AI_GENERATED_NOTE } from './AiGeneratedNote';

describe('AiGeneratedNote (t/1209)', () => {
  it('renders the note as visible text', () => {
    render(<AiGeneratedNote />);
    expect(screen.getByText(AI_GENERATED_NOTE)).toBeTruthy();
    expect(AI_GENERATED_NOTE).toMatch(/not individually checked by a person/);
  });
});
