import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const canReadWebLinks = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { canReadWebLinks } }));

import { WebLinkNote, NO_WEB_LINKS_LINE } from './WebLinkNote';

describe('WebLinkNote (t/3228)', () => {
  beforeEach(() => canReadWebLinks.mockReset());

  it('says so when this copy cannot read links', async () => {
    canReadWebLinks.mockResolvedValue(false);
    render(<WebLinkNote />);
    expect(await screen.findByText(NO_WEB_LINKS_LINE)).toBeTruthy();
  });

  it('says nothing when it can', async () => {
    canReadWebLinks.mockResolvedValue(true);
    const { container } = render(<WebLinkNote />);
    await waitFor(() => expect(canReadWebLinks).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
