// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2506 (Design p/25#1241): selecting a tab brings it fully into view in the sideways-scrolling tab row.
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { useState } from 'react';
import { scrollLeftToShow, useActiveTabInView } from './useActiveTabInView';

describe('scrollLeftToShow', () => {
  it('keeps the scroll when the tab is fully visible', () => {
    expect(scrollLeftToShow(0, 0, 390, 84, 154)).toBe(0);
  });
  it('scrolls right just enough to show a tab cut off at the right edge', () => {
    // Knowledge Graph spans 251..405 in a 390 row
    expect(scrollLeftToShow(0, 0, 390, 251, 154)).toBe(15);
  });
  it('scrolls left to show a tab cut off at the left edge, never below 0', () => {
    expect(scrollLeftToShow(0, 100, 390, -40, 84)).toBe(60);
    expect(scrollLeftToShow(10, 5, 390, 0, 84)).toBe(0);
  });
  it('accounts for the row\'s own left offset and current scroll', () => {
    expect(scrollLeftToShow(20, 50, 300, 300, 100)).toBe(130); // start 330, end 430 > 350: scrollLeft 430-300
  });
});

function Row({ initial }: { initial: string }) {
  const [tab, setTab] = useState(initial);
  const ref = useActiveTabInView<HTMLDivElement>(tab);
  return (
    <div ref={ref} data-testid="row">
      {['a', 'b'].map(t => <button key={t} className={`node-detail-tab${tab === t ? ' node-detail-tab-active' : ''}`} onClick={() => setTab(t)}>{t}</button>)}
    </div>
  );
}

describe('useActiveTabInView', () => {
  it('scrolls the row to the active tab when the selection changes', () => {
    const { getByTestId, getByText } = render(<Row initial="a" />);
    const row = getByTestId('row');
    Object.defineProperty(row, 'clientWidth', { value: 100, configurable: true });
    row.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
    const b = getByText('b');
    b.getBoundingClientRect = () => ({ left: 90, width: 60 }) as DOMRect;
    b.click();
    return Promise.resolve().then(() => expect(row.scrollLeft).toBe(50));
  });
});
