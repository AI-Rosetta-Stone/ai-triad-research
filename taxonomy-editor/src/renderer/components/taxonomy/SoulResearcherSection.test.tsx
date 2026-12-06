// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1384 follow-up (Quality, p/40#102): SoulResearcherSection, the raw soul document in the Perspective profile's
// 'For researchers' section (moved out of the old SoulDocDialog, whose test went with the dialog).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

// A tag id that fails to PARSE/VALIDATE (the file exists, its content is bad) is not "missing" (t/4534 ask 2).
vi.mock('@lib/debate/tagSoulRegistry', async (importOriginal) => {
  const real = await importOriginal<typeof import('@lib/debate/tagSoulRegistry')>();
  const { ActionableError } = await import('@lib/debate/errors');
  return {
    ...real,
    resolvePoverInfo: (speaker: string, tagSelection?: { tag: string }) => {
      if (tagSelection?.tag === 'broken') {
        throw new ActionableError({ goal: 'Parse tag soul for skeptic:broken', problem: 'Schema validation failed: bad JSON', location: 'test', nextSteps: [] });
      }
      return real.resolvePoverInfo(speaker as never, tagSelection as never);
    },
  };
});

const { SoulResearcherSection } = await import('./SoulDocDialog');

const firstValue = (container: HTMLElement) => container.querySelector('ol.soul-doc-list li')?.textContent ?? '';

describe('SoulResearcherSection', () => {
  beforeEach(() => record.mockClear());

  it('shows the camp\'s base soul without a variant', () => {
    const { container } = render(<SoulResearcherSection pov="skeptic" />);
    expect(firstValue(container)).toMatch(/^Observed over projected/);
  });

  it('passes the Skeptic VARIANT through: each variant shows its own soul', () => {
    const critical = render(<SoulResearcherSection pov="skeptic" variant="critical" />);
    expect(firstValue(critical.container)).toMatch(/^Power accountability/);
    critical.unmount();
    const institutional = render(<SoulResearcherSection pov="skeptic" variant="institutional" />);
    expect(firstValue(institutional.container)).toMatch(/^Deployment evidence over capability evidence/);
  });

  it('is case-insensitive on the camp, and renders nothing for an unknown camp', () => {
    const { container, unmount } = render(<SoulResearcherSection pov="Safetyist" />);
    expect(container.querySelector('.soul-doc-personality')?.textContent).toBeTruthy();
    unmount();
    const unknown = render(<SoulResearcherSection pov="situations" />);
    expect(unknown.container.innerHTML).toBe('');
  });

  it('a variant whose soul is not in the registry shows the not-found message and records a warn, without throwing', () => {
    render(<SoulResearcherSection pov="skeptic" variant="ghost" />);
    expect(screen.getByRole('alert').textContent).toMatch(/Soul document not found/);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ component: 'soul-doc-dialog', level: 'warn' }));
  });

  it('a variant whose soul exists but fails to load says "Couldn\'t load", not "not found" (t/4534)', () => {
    render(<SoulResearcherSection pov="skeptic" variant="broken" />);
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toMatch(/Couldn't load this soul document/);
    expect(alert).not.toMatch(/not found/);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }));
  });
});
