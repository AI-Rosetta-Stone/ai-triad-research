// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { WithOpenWindowIcon } from './OpenWindowIcon';

describe('WithOpenWindowIcon (t/3757)', () => {
  it('is one element, so a flex parent keeps the space before the last word', () => {
    const { container } = render(<div style={{ display: 'flex' }}><WithOpenWindowIcon text="Debate system overview" /></div>);
    const link = container.firstElementChild!;
    expect(link.childNodes).toHaveLength(1);
    expect(link.textContent).toBe('Debate system overview');
    expect(link.querySelector('.open-window-tail')!.textContent).toBe('overview');
  });
});
