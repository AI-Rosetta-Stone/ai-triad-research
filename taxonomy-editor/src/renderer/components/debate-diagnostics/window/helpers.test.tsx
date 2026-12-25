// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { campFacts } from '../camps';
import userEvent from '@testing-library/user-event';

vi.mock('@lib/debate/types', async (importOriginal) => {
  const original = await importOriginal<typeof import('@lib/debate/types')>();
  return {
    ...original,
    POVER_INFO: {
      accelerationist: { label: 'Accelerationist', pov: 'accelerationist' },
      safetyist:       { label: 'Safetyist', pov: 'safetyist' },
      skeptic:         { label: 'Skeptic', pov: 'skeptic' },
    },
  };
});
vi.mock('@lib/debate/soul-docs/accelerationist.soul.json', () => ({ default: { label: 'Accelerationist' } }));
vi.mock('@lib/debate/soul-docs/safetyist.soul.json',       () => ({ default: { label: 'Safetyist' } }));
vi.mock('@lib/debate/soul-docs/skeptic.soul.json',         () => ({ default: { label: 'Skeptic' } }));
vi.mock('@bridge', () => ({
  api: { clipboardWriteText: vi.fn().mockResolvedValue(undefined) },
}));

import {
  countMatches,
  Highlight,
  TrafficLight,
  AifBadge,
  ResizablePre,
} from './helpers';

// ---------------------------------------------------------------------------
// speakerLabel
// ---------------------------------------------------------------------------
describe('speakerLabel', () => {
  const { speakerLabel } = campFacts(BUILTIN_AI_CONTEXT);
  it("returns 'Accelerationist' for 'accelerationist'", () => {
    expect(speakerLabel('accelerationist')).toBe('Accelerationist');
  });

  it("a 'system' speaker with no entry reads as the Moderator, never 'System' (t/2463)", () => {
    expect(speakerLabel('system')).toBe('Moderator');
    expect(speakerLabel('system')).not.toBe('System');
  });

  it("a debate-written entry says its own role when its type is passed (Design's table, t/2460#2)", () => {
    expect(speakerLabel('system', 'statement')).toBe('Moderator');
    expect(speakerLabel('system', 'synthesis')).toBe('Rapporteur');
    expect(speakerLabel('system', 'concluding')).toBe('Rapporteur');
    expect(speakerLabel('system', 'fact-check')).toBe('Fact-checker');
    expect(speakerLabel('system', 'peer_review')).toBe('Debate note');
    expect(speakerLabel('moderator', 'question')).toBe('Moderator');
  });

  it('a camp keeps its own label whatever the entry type is', () => {
    expect(speakerLabel('safetyist', 'synthesis')).toBe('Safetyist');
  });

  it("returns 'Moderator' for 'moderator'", () => {
    expect(speakerLabel('moderator')).toBe('Moderator');
  });

  it("returns 'User' for 'user'", () => {
    expect(speakerLabel('user')).toBe('User');
  });

  it('returns raw string for unknown speaker', () => {
    expect(speakerLabel('unknown-agent')).toBe('unknown-agent');
  });
});

// ---------------------------------------------------------------------------
// countMatches
// ---------------------------------------------------------------------------
describe('countMatches', () => {
  it('returns 0 for empty query', () => {
    expect(countMatches('some text', '')).toBe(0);
  });

  it('returns 0 for empty text', () => {
    expect(countMatches('', 'query')).toBe(0);
  });

  it('returns 0 for no match', () => {
    expect(countMatches('hello world', 'xyz')).toBe(0);
  });

  it('returns 1 for single match', () => {
    expect(countMatches('hello world', 'world')).toBe(1);
  });

  it('returns 3 for multiple matches (case insensitive)', () => {
    expect(countMatches('foo bar foo baz foo', 'foo')).toBe(3);
  });

  it("case insensitive: 'ABC' in 'abc ABC Abc' = 3", () => {
    expect(countMatches('abc ABC Abc', 'ABC')).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Highlight
// ---------------------------------------------------------------------------
describe('Highlight', () => {
  it('renders plain text when no query', () => {
    const { container } = render(<Highlight text="hello world" />);
    expect(container.textContent).toBe('hello world');
    expect(container.querySelectorAll('mark')).toHaveLength(0);
  });

  it('renders mark elements for matches', () => {
    const { container } = render(<Highlight text="hello world hello" query="hello" />);
    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(2);
    expect(marks[0].textContent).toBe('hello');
    expect(marks[1].textContent).toBe('hello');
  });

  it('case-insensitive highlighting', () => {
    const { container } = render(<Highlight text="Hello HELLO hello" query="hello" />);
    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// TrafficLight
// ---------------------------------------------------------------------------
describe('TrafficLight', () => {
  it('renders green dot and label when pass=true', () => {
    const { container } = render(<TrafficLight pass={true} label="OK" />);
    expect(container.textContent).toContain('OK');
    const dot = container.querySelector('span span') as HTMLElement;
    expect(dot.style.background).toBe('var(--success)');
  });

  it('renders red dot and label when pass=false', () => {
    const { container } = render(<TrafficLight pass={false} label="Fail" />);
    expect(container.textContent).toContain('Fail');
    const dot = container.querySelector('span span') as HTMLElement;
    expect(dot.style.background).toBe('var(--danger)');
  });
});

// ---------------------------------------------------------------------------
// AifBadge
// ---------------------------------------------------------------------------
describe('AifBadge', () => {
  it('renders with correct type text', () => {
    const { container } = render(<AifBadge type="I-node" />);
    expect(container.textContent).toBe('I-node');
  });

  it('renders custom label when provided', () => {
    const { container } = render(<AifBadge type="CA-node" label="Attack" />);
    expect(container.textContent).toBe('Attack');
  });
});

// ---------------------------------------------------------------------------
// ResizablePre
// ---------------------------------------------------------------------------
describe('ResizablePre', () => {
  it('renders textarea with provided text', () => {
    render(<ResizablePre text="sample content" />);
    const textarea = screen.getByDisplayValue('sample content');
    expect(textarea).toBeInTheDocument();
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea).toHaveAttribute('readonly');
  });
});
