// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1825: the shared close ×: a button named Close with an icon (no text), forwards its ref, passes attributes through, and is sized by its stylesheet.
import { describe, it, expect, vi } from 'vitest';
import { createRef } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent } from '@testing-library/react';
import { CloseX } from './CloseX';

describe('CloseX', () => {
  it('is a button named Close that shows an icon and no text, and calls onClose', () => {
    const onClose = vi.fn();
    render(<CloseX onClose={onClose} />);
    const button = screen.getByRole('button', { name: 'Close' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('title', 'Close');
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(button);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('takes another label, a class and other attributes, and forwards its ref', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<CloseX ref={ref} onClose={vi.fn()} label="Close term card" className="debate-term-close" data-testid="x" />);
    const button = screen.getByRole('button', { name: 'Close term card' });
    expect(button).toHaveClass('close-x', 'debate-term-close');
    expect(button).toHaveAttribute('data-testid', 'x');
    expect(ref.current).toBe(button);
  });

  it('is 28 px on a mouse and 44 px on a touch screen (stylesheet pin: jsdom has no layout)', () => {
    const css = readFileSync(resolve(__dirname, 'CloseX.css'), 'utf8');
    expect(css).toMatch(/\.close-x\s*\{[^}]*width:\s*28px;[^}]*height:\s*28px;/);
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{\s*\.close-x\s*\{\s*width:\s*44px;\s*height:\s*44px;/);
  });
});
