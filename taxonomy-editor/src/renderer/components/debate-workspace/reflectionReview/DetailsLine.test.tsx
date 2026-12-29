// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3708: the panel's one line, on the real stores (a mocked selector hides a render loop).

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import { useDebateStore } from '../../../hooks/useDebateStore';
import { resetDetailsQueue, useDetailsQueueStore } from '../../../utils/detailsQueue';
import { DetailsLine } from './DetailsLine';

const marked = (id: string) => ({ id, category: 'Beliefs', label: id, description: id, graph_attributes: { _phrase_regen_pending: true } });

function load(...ids: string[]) {
  useTaxonomyStore.setState({ campKeys: ['safetyist'], safetyist: { nodes: ids.map(marked) } } as never);
}

afterEach(() => { cleanup(); resetDetailsQueue(); });

describe('DetailsLine', () => {
  it('is silent with nothing to do, and counts ideas a closed app left, without starting them', () => {
    const retryEnrichment = vi.fn().mockResolvedValue(undefined);
    useDebateStore.setState({ retryEnrichment });
    load();
    render(<DetailsLine />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    act(() => load('saf-beliefs-001', 'saf-beliefs-002'));
    expect(screen.getByRole('status')).toHaveTextContent('2 ideas are missing details');
    expect(retryEnrichment).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retryEnrichment).toHaveBeenCalledWith('saf-beliefs-001', 'safetyist');
  });

  it('counts what is running and what failed', () => {
    load();
    render(<DetailsLine />);
    act(() => useDetailsQueueStore.setState({ waiting: 2, failed: [{ nodeId: 'x', pov: 'safetyist' }] }));
    expect(screen.getByRole('status')).toHaveTextContent('Adding details: 2 left · 1 failed');
    act(() => useDetailsQueueStore.setState({ waiting: 0 }));
    expect(screen.getByRole('status')).toHaveTextContent('1 idea is missing details');
  });
});
