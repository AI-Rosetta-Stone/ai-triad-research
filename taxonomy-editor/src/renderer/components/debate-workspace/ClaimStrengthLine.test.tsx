import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { claimStrengthText, ClaimStrengthLine } from './ClaimStrengthLine';
import { usePreferencesStore } from '../../store/preferencesStore';

describe('claimStrengthText', () => {
  it('names the band, the score and the change from the base strength', () => {
    expect(claimStrengthText({ base_strength: 0.94, computed_strength: 0.96 })).toBe('Strength: Strong 0.96 (+0.02)');
    expect(claimStrengthText({ base_strength: 0.6, computed_strength: 0.41 })).toBe('Strength: Weak 0.41 (-0.19)');
  });
  it('leaves the change out when it is tiny, and falls back to the base strength, then 0.5', () => {
    expect(claimStrengthText({ base_strength: 0.9, computed_strength: 0.905 })).toBe('Strength: Strong 0.91');
    expect(claimStrengthText({ base_strength: 0.7 })).toBe('Strength: Moderate 0.70');
    expect(claimStrengthText({})).toBe('Strength: Moderate 0.50');
  });
});

describe('ClaimStrengthLine', () => {
  const node = { id: 'AN-1', base_strength: 0.94, computed_strength: 0.96 } as never;
  it('shows in the Advanced view with its explanation link, and not in Simple', () => {
    usePreferencesStore.setState({ viewMode: 'advanced' });
    const { unmount } = render(<ClaimStrengthLine node={node} />);
    const line = document.querySelector('.sh-claim-strength')!;
    expect(line.firstChild?.textContent! + line.querySelector('.sh-claim-strength-tail')!.textContent).toBe('Strength: Strong 0.96 (+0.02)');
    // t/2153: the link is a text link with a name that says where it goes; the last word stays in its own nowrap span.
    const link = screen.getByRole('link', { name: /^How claim strength is scored, opens on GitHub in your browser/ });
    expect(line.contains(link)).toBe(true);
    expect(line.querySelector('.sh-claim-strength-tail')?.textContent).toBe('(+0.02)');
    unmount();
    usePreferencesStore.setState({ viewMode: 'simple' });
    render(<ClaimStrengthLine node={node} />);
    expect(screen.queryByText(/Strength:/)).toBeNull();
  });
});
