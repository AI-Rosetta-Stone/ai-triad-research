// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1767: crumbs without a `key` (the place's own links and text) fall back to their index as the React key. Its own file: React warns about a missing key
// once per session, so an earlier render in a shared file would use the warning up before the spy is installed.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LocationBar } from './LocationBar';

describe('list keys (t/1767)', () => {
  it('keyless crumbs render with the index as key: no React key warning', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<LocationBar crumbs={[{ text: 'Debate', href: '/debate' }, { text: 'Climate', href: '/debate/x' }, { text: 'Brief' }]} tool="debate" onUp={vi.fn()} />);
    expect(error.mock.calls.some(c => String(c[0]).includes('key'))).toBe(false);
    expect(screen.getAllByRole('link')).toHaveLength(2);
    error.mockRestore();
  });
});
