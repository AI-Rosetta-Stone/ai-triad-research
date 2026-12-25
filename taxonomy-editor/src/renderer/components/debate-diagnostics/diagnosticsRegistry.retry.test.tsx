// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1835 (#6603): a section whose chunk failed to load shows the host's Retry, and remounting it loads the chunk again.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { DebateSession } from '../../types/debate';

const chunk = vi.hoisted(() => ({ attempts: 0, failFirst: true }));
vi.mock('./diagnosticsSectionBody', () => {
  chunk.attempts++;
  if (chunk.failFirst && chunk.attempts === 1) throw new Error('Failed to fetch dynamically imported module');
  return { DiagnosticsSectionBody: ({ spec }: { spec: { label: string } }) => <p>{spec.label} loaded</p> };
});

import { getDiagnosticsSection } from './diagnosticsRegistry';

class Boundary extends React.Component<{ children: React.ReactNode; onRetry: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <button onClick={() => { this.setState({ failed: false }); this.props.onRetry(); }}>Retry</button>
      : this.props.children;
  }
}

const debate = { id: 'd', title: 'T', created_at: '', updated_at: '', phase: 'debate', topic: { original: 'q', refined: null, final: 'q' }, transcript: [], context_summaries: [] } as unknown as DebateSession;

describe('a failed section chunk can be retried', () => {
  it('the first import rejects, the boundary shows Retry, and a remount loads the section', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const def = getDiagnosticsSection('transcript');
    function Host() {
      const [key, setKey] = React.useState(0);
      return <Boundary onRetry={() => setKey(k => k + 1)}><def.Component key={key} debate={debate} host="workspace" /></Boundary>;
    }
    render(<Host />);
    const retry = await screen.findByRole('button', { name: 'Retry' }, { timeout: 5000 });
    expect(chunk.attempts).toBe(1);
    retry.click();
    expect(await screen.findByText('Transcript loaded', {}, { timeout: 5000 })).toBeTruthy();
    expect(chunk.attempts).toBe(2); // the failed import was not cached
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    errors.mockRestore();
  });
});
