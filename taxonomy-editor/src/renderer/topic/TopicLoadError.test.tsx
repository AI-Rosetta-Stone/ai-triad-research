// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TopicLoadError } from './TopicLoadError';

describe('TopicLoadError (t/2604)', () => {
  it('distinguishes unknown, unavailable and failed loads without naming an AI camp', () => {
    for (const [error, title] of [['unknown', 'This topic does not exist'], ['unavailable', 'This topic is unavailable'], ['load', 'The topic could not be loaded']] as const) {
      const { unmount } = render(<TopicLoadError error={error} />);
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: title })).toHaveFocus();
      expect(document.querySelector('main')!.getAttribute('role')).toBeNull();
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/Accelerationist|Safetyist|Skeptic/);
      unmount();
    }
  });

  it('a manifest failure offers no retry and says to restart', () => {
    render(<TopicLoadError error="load" restart detail="topic.json is not valid JSON" />);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByText('Restart the app after fixing it.')).toBeInTheDocument();
  });

  it('a desktop failure that a reload can fix shows its reason and a retry', () => {
    render(<TopicLoadError error="load" detail="the personas could not be read" />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText('Restart the app after fixing it.')).toBeNull();
  });

  it('unknown offers the default topic and the others offer a retry', () => {
    const first = render(<TopicLoadError error="unknown" />);
    expect(screen.getByRole('link', { name: 'Back to the default topic' })).toHaveAttribute('href', '/');
    first.unmount();
    render(<TopicLoadError error="unavailable" />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
