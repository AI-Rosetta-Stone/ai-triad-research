// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RegenerateButton, REGENERATE_LOCKED_REASON } from './RegenerateButton';

describe('RegenerateButton (t/1898)', () => {
  it('an open button regenerates on click and shows no reason', () => {
    const onRegenerate = vi.fn();
    render(<RegenerateButton className="x" generating={false} locked={false} onRegenerate={onRegenerate} />);
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).not.toHaveAttribute('aria-describedby');
    fireEvent.click(button);
    expect(onRegenerate).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(REGENERATE_LOCKED_REASON)).toBeNull();
  });

  it('a locked button stays focusable, is aria-disabled, shows the reason and ignores a click', () => {
    const onRegenerate = vi.fn();
    render(<RegenerateButton className="x" generating locked onRegenerate={onRegenerate} />);
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')).toHaveTextContent('Fixed by hand. Edit the formal description to replace it.');
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(onRegenerate).not.toHaveBeenCalled();
  });

  it('a description still generating is natively disabled with no reason line', () => {
    render(<RegenerateButton className="x" generating locked={false} onRegenerate={vi.fn()} />);
    expect(screen.getByRole('button', { name: /regenerate/i })).toBeDisabled();
    expect(screen.queryByText(REGENERATE_LOCKED_REASON)).toBeNull();
  });
});
