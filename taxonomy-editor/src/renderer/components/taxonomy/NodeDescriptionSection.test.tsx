// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4574 spec §2.4: the Formal description parses into a lead sentence plus
// ENCOMPASSES/EXCLUDES clauses, falling back to the full text as paragraphs when it
// can't parse — never dropping content.

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { parseFormalDescription, DescriptionSection } from './NodeDescriptionSection';
import { usePlainDescriptionStore } from '../../utils/plainDescriptionQueue';

describe('parseFormalDescription (t/4574 spec §2.4)', () => {
  it('parses a well-formed genus-differentia description into lead + encompasses + excludes', () => {
    const desc = 'A Belief within accelerationist discourse that AI progress should be unregulated.\nEncompasses: open-source models, rapid deployment.\nExcludes: safety-first regulation.';
    const parsed = parseFormalDescription(desc);
    expect(parsed).toEqual({
      lead: 'A Belief within accelerationist discourse that AI progress should be unregulated.',
      encompasses: 'open-source models, rapid deployment.',
      excludes: 'safety-first regulation.',
    });
  });

  it('parses when only Encompasses is present', () => {
    const desc = 'A Desire within safetyist discourse for caution.\nEncompasses: slow rollout, audits.';
    const parsed = parseFormalDescription(desc);
    expect(parsed?.lead).toBe('A Desire within safetyist discourse for caution.');
    expect(parsed?.encompasses).toBe('slow rollout, audits.');
    expect(parsed?.excludes).toBeUndefined();
  });

  it('falls back to null (full-text paragraphs) when neither marker is present — never drops text', () => {
    const desc = 'A plain description with no genus-differentia markers at all.';
    expect(parseFormalDescription(desc)).toBeNull();
  });

  it('falls back to null when the lead would be empty', () => {
    const desc = 'Encompasses: something.\nExcludes: something else.';
    expect(parseFormalDescription(desc)).toBeNull();
  });

  it('returns null for an undefined description', () => {
    expect(parseFormalDescription(undefined)).toBeNull();
  });
});

// t/1898 (Quality p/57#806): the Advanced toolbar's Regenerate while the plain text is being generated (null) vs hand-fixed.
describe('DescriptionSection Regenerate states (t/1898)', () => {
  const renderSection = (extra: Record<string, unknown>) => render(
    <DescriptionSection
      node={{ id: 'acc-beliefs-001', label: 'L', description: 'A description of the node that is long enough.', ...extra } as never}
      readOnly={false}
      err={() => undefined}
      nodeDetailMode="advanced"
      descMode="formal"
      setDescMode={vi.fn()}
      update={vi.fn()}
    />,
  );

  it('is natively disabled with no reason line while the plain description is being written', () => {
    usePlainDescriptionStore.setState({ jobs: { 'acc-beliefs-001': { state: 'queued' } } });
    renderSection({ plain_description: null });
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(/Fixed by hand/)).toBeNull();
    usePlainDescriptionStore.setState({ jobs: {} });
  });

  it('is enabled for a missing plain description (t/3561)', () => {
    renderSection({ plain_description: null });
    expect(screen.getByRole('button', { name: /regenerate/i })).toBeEnabled();
  });

  it('is aria-disabled with the reason, not natively disabled, for a hand-fixed description with null plain text', () => {
    renderSection({ plain_description: null, plain_description_provenance: 'agent-corrected' });
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/Fixed by hand/)).toBeInTheDocument();
  });

  it('is enabled for a generated plain description', () => {
    renderSection({ plain_description: 'Plain.', plain_description_provenance: 'ai-generated' });
    expect(screen.getByRole('button', { name: /regenerate/i })).toBeEnabled();
  });
});
