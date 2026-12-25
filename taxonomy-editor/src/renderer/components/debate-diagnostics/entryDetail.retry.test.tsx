// t/1849: a failed import of the heavy host module is forgotten, so a remount retries it (hostModule = null in the catch).
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { DebateSession } from '../../types/debate';

let attempts = 0;
vi.mock('./EntryDetailHost', () => {
  attempts += 1;
  if (attempts === 1) throw new Error('chunk load failed');
  return { EntryDetailHost: () => <p role="note">host loaded</p> };
});

import { EntryDetail } from './entryDetail';

class Boundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p>load failed</p> : this.props.children; }
}
const debate = { id: 'd', transcript: [] } as unknown as DebateSession;

describe('EntryDetail host import retry', () => {
  it('a failed load shows the failure, and a fresh mount loads the host', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = render(<Boundary><EntryDetail debate={debate} entryId="e" host="workspace" hosted={false} /></Boundary>);
    await waitFor(() => expect(screen.getByText('load failed')).toBeTruthy());
    first.unmount();
    render(<Boundary><EntryDetail debate={debate} entryId="e" host="workspace" hosted={false} /></Boundary>);
    await waitFor(() => expect(screen.getByText('host loaded')).toBeTruthy(), { timeout: 10000 });
  });
});
