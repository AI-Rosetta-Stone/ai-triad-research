// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1605: a vocabulary mark opens a card with that perspective's definition and 'See other perspectives (N)'; the Vocabulary view focuses the term.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VocabMark } from './VocabMark';
import { VocabTermsView } from './VocabularyPanel';
vi.mock('../../utils/scrollWithin', async (orig) => {
  const actual = await orig<typeof import('../../utils/scrollWithin')>();
  return { ...actual, scrollWithin: vi.fn(actual.scrollWithin) };
});
import { scrollWithin } from '../../utils/scrollWithin';

let mockColloquial: unknown[] = [];
let mockStandardized: unknown[] = [];
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: (selector: (s: unknown) => unknown) => selector({
    vocabularyTerms: { colloquial: mockColloquial, standardized: mockStandardized }, activeDebateId: 'd1', ensureVocabulary: vi.fn(),
  }),
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (selector: (s: unknown) => unknown) => selector({ navigateToLineage: vi.fn() }) }));
vi.mock('../../data/lineageLookup', () => ({ getLineageInfo: () => undefined, getAllLineages: () => ({}) }));

const std = (canonical: string, definition: string) => ({ canonical_form: canonical, display_form: canonical, definition });

beforeEach(() => {
  mockStandardized = [std('safety (existential)', 'Preventing irreversible harm.'), std('safety (empirical)', 'Verifying behaviour by testing.')];
  mockColloquial = [{
    colloquial_term: 'safety',
    resolves_to: [
      { standardized_term: 'safety (existential)', when: '', default_for_camp: 'safetyist' },
      { standardized_term: 'safety (empirical)', when: '', default_for_camp: 'accelerationist' },
    ],
  }];
});

const info = { key: 'k', text: 'safety', colloquial: 'safety', canonical: 'safety (existential)', confidence: 'high' };

describe('VocabMark', () => {
  it('pins a card with the term, the camp line and that perspective\'s definition', async () => {
    renderWithTopic(<VocabMark info={info} speakerPov="safetyist" onSeeOthers={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'safety' }));
    const card = screen.getByRole('dialog', { name: 'safety' });
    expect(card).toHaveTextContent('As the Safetyist uses it');
    expect(card).toHaveTextContent('Preventing irreversible harm.');
    expect(card).not.toHaveTextContent('Verifying behaviour by testing.');
  });

  it('See other perspectives (1) closes the card and asks for the Vocabulary view at this term', async () => {
    const onSeeOthers = vi.fn();
    renderWithTopic(<VocabMark info={info} speakerPov="safetyist" onSeeOthers={onSeeOthers} />);
    await userEvent.click(screen.getByRole('button', { name: 'safety' }));
    await userEvent.click(screen.getByRole('button', { name: 'See other perspectives (1)' }));
    expect(onSeeOthers).toHaveBeenCalledWith('safety');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('no button, and a muted line, when only one perspective defines the term', async () => {
    mockColloquial = [{ colloquial_term: 'safety', resolves_to: [{ standardized_term: 'safety (existential)', when: '', default_for_camp: 'safetyist' }] }];
    renderWithTopic(<VocabMark info={info} speakerPov="safetyist" onSeeOthers={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'safety' }));
    expect(screen.queryByRole('button', { name: /See other perspectives/ })).toBeNull();
    expect(screen.getByRole('dialog')).toHaveTextContent('Only the Safetyist defines this term here.');
  });

  it('a missing definition says so rather than showing nothing', async () => {
    mockStandardized = [];
    renderWithTopic(<VocabMark info={info} speakerPov="safetyist" onSeeOthers={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'safety' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('No definition in the dictionary.');
  });
});

describe('VocabTermsView focusTerm', () => {
  const resolutions = [{ colloquial: 'safety', canonical: 'safety (existential)', confidence: 'high' }];
  it('opens the requested term, focuses its row and announces the view', () => {
    const { rerender } = renderWithTopic(<VocabTermsView resolutions={resolutions} speakerPov="safetyist" />);
    expect(screen.queryByRole('status')).toBeNull();
    act(() => { rerender(<VocabTermsView resolutions={resolutions} speakerPov="safetyist" focusTerm={{ term: 'safety', nonce: 1 }} />); });
    const toggle = screen.getByRole('button', { name: /safety/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByRole('status')).toHaveTextContent('Showing the Vocabulary view');
  });
  it('centres the requested row in its pane through scrollWithin (t/1663)', () => {
    vi.mocked(scrollWithin).mockClear();
    renderWithTopic(<VocabTermsView resolutions={resolutions} speakerPov="safetyist" focusTerm={{ term: 'safety', nonce: 1 }} />);
    const row = document.querySelector('[data-vocab-key]');
    expect(row).not.toBeNull();
    expect(scrollWithin).toHaveBeenCalledWith(row, { block: 'center' });
  });
  it('a focus request present at mount (the view mounts after the flip) is honoured', () => {
    renderWithTopic(<VocabTermsView resolutions={resolutions} speakerPov="safetyist" focusTerm={{ term: 'safety', nonce: 1 }} />);
    expect(screen.getByRole('button', { name: /safety/ })).toHaveAttribute('aria-expanded', 'true');
  });
});
