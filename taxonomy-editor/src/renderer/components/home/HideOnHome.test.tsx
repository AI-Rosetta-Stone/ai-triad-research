// t/1491 (t/1487): HideOnHome hides its children on the Home tab only; every other tab shows them.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ tab: 'rosetta-stone' }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel: (s: { activeTab: string }) => unknown) => sel({ activeTab: h.tab }),
}));

import { HideOnHome } from './HideOnHome';

describe('HideOnHome', () => {
  it('renders nothing on the Home tab', () => {
    h.tab = 'rosetta-stone';
    const { container } = render(<HideOnHome><p>banner</p></HideOnHome>);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByText('banner')).toBeNull();
  });

  it.each(['debate', 'chat', 'opeds', 'accelerationist', 'inquiry'])('renders its children on %s', (tab) => {
    h.tab = tab;
    render(<HideOnHome><p>banner</p></HideOnHome>);
    expect(screen.getByText('banner')).toBeInTheDocument();
  });
});
