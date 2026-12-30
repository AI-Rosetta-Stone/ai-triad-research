// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3772: a home persona button that names a use asks for New debate with it; the others go to the debate box.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { builtinAiIntroFields } from '@lib/electron-shared/introCopyFor';

const { requestNewDebate, setActiveTab } = vi.hoisted(() => ({ requestNewDebate: vi.fn(), setActiveTab: vi.fn() }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: { getState: () => ({ requestNewDebate }) } }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ setActiveTab }) } }));
// The real fields the AI topic resolves to: they carry no `use`, which a hand-written mock would hide.
let isAiTopic = true;
vi.mock('../../topic/useIntroCopy', () => ({ useIntroCopy: () => ({ fields: builtinAiIntroFields(), isAiTopic }) }));

const { HomePersonas } = await import('./HomeSections');

describe('the home persona buttons (t/3772)', () => {
  const onDebate = vi.fn();
  beforeEach(() => { vi.clearAllMocks(); isAiTopic = true; render(<HomePersonas onDebate={onDebate} />); });
  const choose = (label: string, cta: string) => {
    fireEvent.click(screen.getByRole('button', { name: label }));
    fireEvent.click(screen.getByRole('button', { name: cta }));
  };

  it.each([['Policy staff', 'Debate my draft', 'test_draft'], ['AI lab policy teams', 'Debate my proposal', 'test_draft'], ['Educators', 'Debate a class topic', 'teach_argument'], ['Journalists', 'Debate my story', 'research_story']])(
    '%s opens New debate with its use', (label, cta, use) => {
      choose(label, cta);
      expect(requestNewDebate).toHaveBeenCalledWith({ use });
      expect(setActiveTab).toHaveBeenCalledWith('debate');
      expect(onDebate).not.toHaveBeenCalled();
    });

  it('another topic\'s buttons go to the debate box, even under the same label', () => {
    isAiTopic = false;
    choose('Educators', 'Debate a class topic');
    expect(onDebate).toHaveBeenCalled();
    expect(requestNewDebate).not.toHaveBeenCalled();
  });

  it('a button with no use goes to the debate box', () => {
    choose('Researchers', 'Debate a claim');
    expect(onDebate).toHaveBeenCalled();
    expect(requestNewDebate).not.toHaveBeenCalled();
  });
});
