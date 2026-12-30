// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { DraftNote, DraftPart } from '@lib/debate/draftTest/types';
import { DraftingNotes, draftingNotesOf } from './DraftingNotes';

afterEach(cleanup);
const note = (by: string, quote: string, text: string, kind: DraftNote['kind'] = 'unclear'): DraftNote => ({ by, quote, note: text, kind, entry_ids: ['e'] });
const part = (notes?: DraftNote[]): DraftPart => ({ id: 'P1', title: 'One', text: 'every refusal', state: 'done', problems: [], notes });

describe('drafting notes (D-333)', () => {
  const p = part([note('safetyist', 'every refusal', 'Which refusals?'), note('skeptic', 'Every  refusal', 'which refusals?'), note('skeptic', 'every refusal', 'By when?'), note('skeptic', 'x', 'Both at once.', 'contradiction')]);
  it('lists one entry per passage, each distinct note once, and leaves wording problems to Problems to fix', () => {
    expect(draftingNotesOf(p).map(e => [e.by, e.notes])).toEqual([[['safetyist', 'skeptic'], ['Which refusals?', 'By when?']]]);
  });
  it('is folded, and shows nothing for a part without notes', () => {
    const { container } = render(<DraftingNotes part={p} campLabel={id => id} />);
    expect(screen.getByText('Drafting notes (1)').closest('details')?.open).toBe(false);
    cleanup();
    expect(render(<DraftingNotes part={part()} campLabel={id => id} />).container.innerHTML).toBe('');
    expect(container).toBeTruthy();
  });
});
