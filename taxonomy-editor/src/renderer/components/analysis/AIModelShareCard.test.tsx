// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('./analyticsCards.css', () => ({}));

const { AIModelShareCard } = await import('./AIModelShareCard');
import type { AICostAggregate } from './AnalyticsDashboard';

// Three models with clean shares of a $0.10 total: 50 / 30 / 20.
const THREE_MODELS: AICostAggregate = {
  calls: 13, tokensIn: 1000, tokensOut: 500, costUsd: 0.1,
  byModel: {
    gemini: { calls: 6, tokensIn: 500, tokensOut: 250, costUsd: 0.05 },
    claude: { calls: 4, tokensIn: 300, tokensOut: 150, costUsd: 0.03 },
    'gpt-4': { calls: 3, tokensIn: 200, tokensOut: 100, costUsd: 0.02 },
  },
};

describe('AIModelShareCard (t/2874)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('shows the empty state when there is no spend', () => {
    render(<AIModelShareCard aiCost={undefined} modelFilter={null} onSelectModel={() => {}} />);
    expect(screen.getByText('No AI calls in this period')).toBeInTheDocument();
  });

  it('lists models sorted by cost, each with its share of total spend', () => {
    const { container } = render(
      <AIModelShareCard aiCost={THREE_MODELS} modelFilter={null} onSelectModel={() => {}} />,
    );
    expect(screen.getByText('Top Models')).toBeInTheDocument();
    const names = container.querySelectorAll('.analytics-model-name');
    expect([...names].map(n => n.textContent)).toEqual(['gemini', 'claude', 'gpt-4']);
    expect(container.textContent).toContain('50.0%');
    expect(container.textContent).toContain('30.0%');
    expect(container.textContent).toContain('20.0%');
    expect(container.textContent).toContain('$0.0500');
  });

  it('clicking a model row requests that model as the filter; the active row is aria-pressed', () => {
    const onSelectModel = vi.fn();
    const { rerender } = render(
      <AIModelShareCard aiCost={THREE_MODELS} modelFilter={null} onSelectModel={onSelectModel} />,
    );
    fireEvent.click(screen.getByText('gemini'));
    expect(onSelectModel).toHaveBeenCalledWith('gemini');
    fireEvent.click(screen.getByText('claude'));
    expect(onSelectModel).toHaveBeenCalledWith('claude');

    // The pressed state follows the parent's modelFilter prop.
    rerender(<AIModelShareCard aiCost={THREE_MODELS} modelFilter="gemini" onSelectModel={onSelectModel} />);
    expect(screen.getByText('gemini').closest('button')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('claude').closest('button')).toHaveAttribute('aria-pressed', 'false');
  });

  it('caps the list at the top 5 and aggregates the remainder as a non-interactive row', () => {
    const byModel: AICostAggregate['byModel'] = {};
    for (let i = 0; i < 7; i++) {
      byModel[`model-${i}`] = { calls: 1, tokensIn: 0, tokensOut: 0, costUsd: 0.01 * (7 - i) };
    }
    const aiCost: AICostAggregate = { calls: 7, tokensIn: 0, tokensOut: 0, costUsd: 0.28, byModel };
    const { container } = render(
      <AIModelShareCard aiCost={aiCost} modelFilter={null} onSelectModel={() => {}} />,
    );
    const buttons = container.querySelectorAll('button.analytics-model-row');
    expect(buttons).toHaveLength(5);
    const other = screen.getByText(/Other \(2 models\)/);
    expect(other.closest('button')).toBeNull();
    expect(other.textContent).toContain('Other (2 models)');
  });

  it('renders zero shares without NaN when the total spend is zero', () => {
    const aiCost: AICostAggregate = {
      calls: 2, tokensIn: 10, tokensOut: 5, costUsd: 0,
      byModel: {
        gemini: { calls: 1, tokensIn: 5, tokensOut: 2, costUsd: 0 },
        claude: { calls: 1, tokensIn: 5, tokensOut: 3, costUsd: 0 },
      },
    };
    const { container } = render(
      <AIModelShareCard aiCost={aiCost} modelFilter={null} onSelectModel={() => {}} />,
    );
    expect(container.textContent).toContain('0.0%');
    expect(container.textContent).not.toContain('NaN');
    expect(container.textContent).not.toContain('Infinity');
  });
});