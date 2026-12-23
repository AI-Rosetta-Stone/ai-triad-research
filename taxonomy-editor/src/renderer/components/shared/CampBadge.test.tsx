// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { CampBadge } from './CampBadge';

describe('CampBadge (t/2757)', () => {
  it('hands the camp colour and tint to CSS as variables and names no camp in its class', () => {
    const { container } = render(<CampBadge prefix="xyz">XYZ</CampBadge>);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toBe('pov-badge');
    expect(el.style.getPropertyValue('--camp-color')).toBe('var(--color-xyz)');
    expect(el.style.getPropertyValue('--camp-tint')).toBe('var(--color-xyz-bg)');
  });
});
