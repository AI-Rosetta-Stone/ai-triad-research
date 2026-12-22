// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2861: the steelman-vulnerability tab shows the topic's camps from either stored form: the AI pack's `from_<camp>` names render as before, and a camp-map node of another topic renders its own camps.

import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { NodeDetailSteelmanTab } from './NodeDetailSteelmanTab';

const twoCampTopic = () => {
  const { compat: _aiCompat, ...form } = toPublicTopic(BUILTIN_AI_CONTEXT) as ReturnType<typeof toPublicTopic> & { compat?: unknown }; // another topic has no AI field names
  const camps = form.camps.slice(0, 2).map((c, i) => ({ ...c, key: i === 0 ? 'utilities' : 'regulators', prefix: i === 0 ? 'utl' : 'reg', label: i === 0 ? 'Utilities' : 'Regulators' }));
  return createPageTopicContext('energy-policy', { ...form, camps });
};
const nodeWith = (sv: unknown) => ({ id: 'x-beliefs-001', graph_attributes: { steelman_vulnerability: sv } }) as never;

describe('NodeDetailSteelmanTab camps (t/2861)', () => {
  it('the AI topic renders its from_<camp> names with the camps\' labels, in the topic order, and skips an empty one', () => {
    renderWithTopic(<NodeDetailSteelmanTab node={nodeWith({ from_accelerationist: 'Acc text', from_skeptic: 'Skp text' })} readOnly update={vi.fn()} />);
    expect(screen.getByText('Accelerationist:')).toBeTruthy();
    expect(screen.getByText('Acc text')).toBeTruthy();
    expect(screen.getByText('Skp text')).toBeTruthy();
    expect(screen.queryByText('Safetyist:')).toBeNull();
  });

  it('a camp-map node of another topic renders that topic\'s camps', () => {
    renderWithTopic(<NodeDetailSteelmanTab node={nodeWith({ utilities: 'Grid text', regulators: 'Rule text' })} readOnly update={vi.fn()} />, twoCampTopic());
    expect(screen.getByText('Utilities:')).toBeTruthy();
    expect(screen.getByText('Grid text')).toBeTruthy();
    expect(screen.getByText('Regulators:')).toBeTruthy();
    expect(screen.getByText('Rule text')).toBeTruthy();
    expect(screen.queryByText('Accelerationist:')).toBeNull();
  });

  it('editing writes back in the form the topic stores (the camp map for another topic)', () => {
    const update = vi.fn();
    renderWithTopic(<NodeDetailSteelmanTab node={nodeWith({ utilities: 'Grid text', regulators: 'Rule text' })} update={update} />, twoCampTopic());
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'Changed' } });
    const written = update.mock.calls[0][0].graph_attributes.steelman_vulnerability;
    expect(written).toEqual({ utilities: 'Changed', regulators: 'Rule text' });
  });

  it('editing the AI topic keeps the from_<camp> names', () => {
    const update = vi.fn();
    renderWithTopic(<NodeDetailSteelmanTab node={nodeWith({ from_accelerationist: 'Acc text' })} update={update} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Acc changed' } });
    expect(update.mock.calls[0][0].graph_attributes.steelman_vulnerability).toMatchObject({ from_accelerationist: 'Acc changed' });
  });
});
