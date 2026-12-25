// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3372: the exchange view splits a debate by the open topic's camp names.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { renderWithTopic } from '../../../../topic/testing';
import { DebateExchangeRich } from './DebateExchangeRich';

vi.mock('../../../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));

function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<{ key: string; label: string; prefix: string; taxonomyFile: string }> };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => {
    const key = ['builder', 'steward', 'witness'][i];
    return { ...c, key, label: ['Builder', 'Steward (coast)', 'Witness'][i], prefix: ['bld', 'stw', 'wit'][i], taxonomyFile: `${key}.json` };
  });
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

describe('DebateExchangeRich', () => {
  it('splits an AI-topic exchange by camp and persona names', () => {
    renderWithTopic(<DebateExchangeRich content={'Safetyist: first point\nCassandra [rebut]: second point'} />);
    expect(screen.getByText('Safetyist').getAttribute('style')).toContain('var(--color-saf)');
    expect(screen.getByText('Cassandra')).toBeInTheDocument();
    expect(screen.getByText('rebut')).toBeInTheDocument();
  });

  it("splits another topic's exchange by its own camp names", () => {
    renderWithTopic(<DebateExchangeRich content={'Builder: first point\nSteward (coast): second point'} />, otherTopic());
    expect(screen.getByText('Builder').getAttribute('style')).toContain('var(--color-bld)');
    expect(screen.getByText('second point')).toBeInTheDocument();
  });

  it("does not split another topic's text on the AI topic's names", () => {
    const { container } = renderWithTopic(<DebateExchangeRich content={'Sentinel: a sensor reading'} />, otherTopic());
    expect(container.querySelector('pre')?.textContent).toBe('Sentinel: a sensor reading');
  });
});
