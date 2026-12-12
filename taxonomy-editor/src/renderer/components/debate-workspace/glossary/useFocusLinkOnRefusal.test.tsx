// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1885 (Design p/14#564, Quality p/19#104): after a refused save on 'Link to an existing item' focus goes to the checked link row (else the first),
// with preventScroll; nothing else (another failure kind, or the Write a definition choice) moves focus.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useFocusLinkOnRefusal } from './useFocusLinkOnRefusal';
import type { SaveFailure } from './editorLogic';

function Rows({ failure, choice, checked }: { failure: SaveFailure | null; choice: 'link' | 'text'; checked: number | null }) {
  useFocusLinkOnRefusal(failure, choice);
  return (
    <div className="glossary-candidates">
      {[0, 1, 2].map(i => <input key={i} type="radio" name="r" aria-label={`row ${i}`} defaultChecked={checked === i} />)}
    </div>
  );
}
const refused: SaveFailure = { kind: 'refused', message: 'No.' };

afterEach(() => vi.restoreAllMocks());

describe('useFocusLinkOnRefusal (t/1885)', () => {
  it('focuses the checked row after a refusal on the link choice', () => {
    render(<Rows failure={refused} choice="link" checked={1} />);
    expect(document.activeElement).toBe(screen.getByLabelText('row 1'));
  });

  it('focuses the first row when none is checked', () => {
    render(<Rows failure={refused} choice="link" checked={null} />);
    expect(document.activeElement).toBe(screen.getByLabelText('row 0'));
  });

  it('focuses nothing on the Write a definition choice', () => {
    render(<Rows failure={refused} choice="text" checked={1} />);
    expect(document.activeElement).toBe(document.body);
  });

  it('focuses nothing for a network failure, another failure kind, or no failure', () => {
    for (const failure of [{ kind: 'network', message: 'x' }, { kind: 'conflict', message: 'x' }, { kind: 'forbidden', message: 'x' }, null] as (SaveFailure | null)[]) {
      const { unmount } = render(<Rows failure={failure} choice="link" checked={1} />);
      expect(document.activeElement).toBe(document.body);
      unmount();
    }
  });

  it('calls focus with preventScroll (a bare focus() scrolls every ancestor: local/no-scroll-ancestors)', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'focus');
    render(<Rows failure={refused} choice="link" checked={1} />);
    expect(spy).toHaveBeenCalledWith({ preventScroll: true });
  });
});
