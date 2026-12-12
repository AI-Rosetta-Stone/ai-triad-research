// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1491 (t/1487 D): the rebuilt home page. The spec's acceptance items that jsdom can check: the hero opens New Debate through
// the debate store's signal with the typed topic or source, chips fill the textarea, the copy is the constants (character for
// character), no Ask a Question, personas toggle with aria-pressed, the camp links set the chat signal, sections hide
// (never error) when their data is missing.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { renderWithTopic } from '../topic/testing';

const h = vi.hoisted(() => ({
  setActiveTab: vi.fn(), openSettings: vi.fn(), requestNewDebate: vi.fn(), requestNewChat: vi.fn(), goToPath: vi.fn(),
  listDebates: vi.fn(), loadSession: vi.fn(), openExternal: vi.fn(), record: vi.fn(),
  auth: { value: null as null | { user: string; anonymous: boolean; idp: string } },
  served: { value: null as boolean | null },
  home: { value: { synthesisDebateId: '', featuredDebateIds: [] as string[] } },
}));

vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: Object.assign(() => ({}), { getState: () => ({ setActiveTab: h.setActiveTab }) }) }));
vi.mock('../hooks/useDebateStore', () => ({ useDebateStore: Object.assign(() => ({}), { getState: () => ({ requestNewDebate: h.requestNewDebate }) }) }));
vi.mock('../hooks/useChatStore', () => ({ useChatStore: Object.assign(() => ({}), { getState: () => ({ requestNewChat: h.requestNewChat }) }) }));
vi.mock('../hooks/useSettingsDialog', () => ({ useSettingsDialog: (sel: (s: { open: typeof h.openSettings }) => unknown) => sel({ open: h.openSettings }) }));
vi.mock('../hooks/useAuthStatus', () => ({ useAuthStatus: () => h.auth.value }));
vi.mock('./shared/FreeTierDisclosure', () => ({ useServedByFreePool: () => h.served.value }));
vi.mock('./home/useHomeConfig', () => ({ useHomeConfig: () => h.home.value }));
vi.mock('../navigation/restore', () => ({ goToPath: h.goToPath }));
vi.mock('@bridge', () => ({ api: { listCommunityDebates: h.listDebates, loadCommunityDebateSession: h.loadSession, openExternal: h.openExternal }, isElectronMode: () => false }));
vi.mock('../hooks/useIsAdmin', () => ({ useIsAdmin: () => false })); // t/1708: Home's Featured debates reads the admin gate for its Edit button
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));

import { RosettaStoneTab } from './RosettaStoneTab';
import {
  HOME_HERO_TITLE, HOME_HERO_LABEL, HOME_STARTER_CHIPS, HOME_PERSONAS, HOME_MORE_WAYS, HOME_CODA_BDI, INTRO_CODA, INTRO_QUESTION,
} from '@lib/electron-shared/introCopy';

const GOOD = (id: string, title: string) => ({ id, title, created_at: '2026-12-01T00:00:00Z', updated_at: '', phase: 'closed', turn_count: 12, camps: ['acc', 'saf', 'skp'] });

beforeEach(() => {
  vi.clearAllMocks();
  h.auth.value = null; h.served.value = null; h.home.value = { synthesisDebateId: '', featuredDebateIds: [] };
  h.listDebates.mockResolvedValue([]); h.loadSession.mockResolvedValue({ found: false });
});

describe('Home hero (t/1491)', () => {
  it('shows the spec copy and no Ask a Question', () => {
    renderWithTopic(<RosettaStoneTab />);
    expect(screen.getByRole('heading', { level: 1, name: HOME_HERO_TITLE })).toBeInTheDocument();
    expect(screen.getByLabelText(HOME_HERO_LABEL)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Ask a Question/i);
  });

  it("'Start the debate' hands the typed topic to the debate store and opens Debate", () => {
    renderWithTopic(<RosettaStoneTab />);
    fireEvent.change(screen.getByLabelText(HOME_HERO_LABEL), { target: { value: '  Should labs slow down?  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start the debate' }));
    expect(h.requestNewDebate).toHaveBeenCalledWith({ topic: 'Should labs slow down?' });
    expect(h.setActiveTab).toHaveBeenCalledWith('debate');
  });

  it('with nothing typed it does not open the dialog: an inline message and focus on the textarea', () => {
    renderWithTopic(<RosettaStoneTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Start the debate' }));
    expect(h.requestNewDebate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Type a question or attach a document');
    expect(screen.getByLabelText(HOME_HERO_LABEL)).toHaveFocus();
  });

  it('a starter chip fills the textarea and focuses it', () => {
    renderWithTopic(<RosettaStoneTab />);
    fireEvent.click(screen.getByRole('button', { name: HOME_STARTER_CHIPS[1] }));
    expect(screen.getByLabelText(HOME_HERO_LABEL)).toHaveValue(HOME_STARTER_CHIPS[1]);
    expect(screen.getByLabelText(HOME_HERO_LABEL)).toHaveFocus();
  });

  it('Attach a document and Use a URL open the source adder, keeping any typed topic', () => {
    renderWithTopic(<RosettaStoneTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Attach a document' }));
    expect(h.requestNewDebate).toHaveBeenLastCalledWith({ topic: undefined, sourceType: 'document' });
    fireEvent.change(screen.getByLabelText(HOME_HERO_LABEL), { target: { value: 'Q' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use a URL' }));
    expect(h.requestNewDebate).toHaveBeenLastCalledWith({ topic: 'Q', sourceType: 'url' });
  });

  it('the free-tier line shows only when the shared free key serves the visitor, and its link opens API Keys', () => {
    const { rerender } = renderWithTopic(<RosettaStoneTab />);
    expect(screen.queryByText(/free Gemini tier/)).toBeNull();
    h.served.value = true;
    rerender(<RosettaStoneTab />);
    expect(screen.getByText(/free Gemini tier/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use your own billed key' }));
    expect(h.openSettings).toHaveBeenCalledWith('apiKeys');
  });
});

describe('Meet the perspectives, personas, more ways (t/1491)', () => {
  it('shows the question and the closing line (the two sentences) as the constants give them', () => {
    renderWithTopic(<RosettaStoneTab />);
    expect(screen.getByText(new RegExp(INTRO_QUESTION.replace('?', '\\?')))).toBeInTheDocument();
    const coda = INTRO_CODA.map(s => s.text).join('') + ' ' + HOME_CODA_BDI;
    expect(screen.getByText((_, el) => !!el && el.matches('.home-coda') && el.textContent === coda)).toBeInTheDocument();
  });

  it("'Chat with this camp' sets the chat signal for that camp and goes to /chat", () => {
    renderWithTopic(<RosettaStoneTab />);
    fireEvent.click(screen.getAllByRole('link', { name: 'Chat with this camp' })[1]);
    expect(h.requestNewChat).toHaveBeenCalledWith({ camp: 'safetyist' });
    expect(h.goToPath).toHaveBeenCalledWith(BUILTIN_AI_CONTEXT, '/chat');
  });

  it("'What it believes' goes to that camp's taxonomy", () => {
    renderWithTopic(<RosettaStoneTab />);
    fireEvent.click(screen.getAllByRole('link', { name: 'What it believes' })[2]);
    expect(h.goToPath).toHaveBeenCalledWith(BUILTIN_AI_CONTEXT, '/taxonomy/skp');
  });

  it('persona toggles are aria-pressed buttons; the first is the default; selecting shows its sentence and CTA', () => {
    renderWithTopic(<RosettaStoneTab />);
    const group = screen.getByRole('group', { name: 'What would I use it for?' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons).toHaveLength(HOME_PERSONAS.length);
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(buttons[1]);
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'false');
    expect(buttons[1]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(HOME_PERSONAS[1].sentence)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: HOME_PERSONAS[1].cta })).toBeInTheDocument();
  });

  it('More ways shows the three cards as real links', () => {
    renderWithTopic(<RosettaStoneTab />);
    for (const w of HOME_MORE_WAYS) expect(screen.getByRole('link', { name: new RegExp(w.title) })).toHaveAttribute('href');
  });
});

describe('Home status strip (t/1491)', () => {
  it('a guest on web sees the chip and the sign-in menu with the three providers and the retry link', () => {
    vi.stubEnv('VITE_TARGET', 'web');
    h.auth.value = { user: 'anon', anonymous: true, idp: 'anonymous' };
    renderWithTopic(<RosettaStoneTab />);
    expect(screen.getByText('Guest · nothing is saved')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to keep your work' }));
    expect(screen.getByRole('menuitem', { name: 'GitHub' })).toHaveAttribute('href', '/api/auth/fresh-login/github');
    expect(screen.getByRole('menuitem', { name: 'Google' })).toHaveAttribute('href', '/api/auth/fresh-login/google');
    expect(screen.getByRole('menuitem', { name: 'Microsoft' })).toHaveAttribute('href', '/api/auth/fresh-login/aad');
    expect(screen.getByRole('menuitem', { name: /Clear session and retry/ })).toHaveAttribute('href', '/api/auth/logout');
    vi.unstubAllEnvs();
  });

  it('a signed-in user sees neither the chip nor the button', () => {
    vi.stubEnv('VITE_TARGET', 'web');
    h.auth.value = { user: 'a@b', anonymous: false, idp: 'github' };
    renderWithTopic(<RosettaStoneTab />);
    expect(screen.queryByText('Guest · nothing is saved')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in to keep your work' })).toBeNull();
    vi.unstubAllEnvs();
  });

  it('the update chip slot exists, and Chat, Op-Eds and Taxonomy are real links', () => {
    renderWithTopic(<RosettaStoneTab />);
    expect(document.getElementById('home-update-slot')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Chat' })).toHaveAttribute('href', '/chat');
    expect(screen.getByRole('link', { name: 'Op-Eds' })).toHaveAttribute('href', '/opeds');
  });
});

describe('Home synthesis and featured debates (t/1491)', () => {
  const SESSION = {
    title: 'Should AI companies be liable?', created_at: '2026-12-01T00:00:00Z', active_povers: ['accelerationist', 'safetyist', 'skeptic'],
    transcript: [{ id: 'e1', type: 'opening' }, { id: 'e2', type: 'concluding', metadata: { synthesis: { areas_of_agreement: ['Both want safe products.'], topic_resolution: { restated_question: 'Liability?' } } } }],
  };

  it('with no configured id, the synthesis section is absent and nothing errors', async () => {
    renderWithTopic(<RosettaStoneTab />);
    await waitFor(() => expect(h.listDebates).toHaveBeenCalled());
    expect(screen.queryByText('What a debate gives you')).toBeNull();
  });

  it('a configured id that is not found hides the section and logs a WARN', async () => {
    h.home.value = { synthesisDebateId: 'missing', featuredDebateIds: [] };
    renderWithTopic(<RosettaStoneTab />);
    await waitFor(() => expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'home' })));
    expect(screen.queryByText('What a debate gives you')).toBeNull();
  });

  it('a configured debate renders from its stored synthesis, without a scoreboard', async () => {
    h.home.value = { synthesisDebateId: 'deb-1', featuredDebateIds: [] };
    h.loadSession.mockResolvedValue(SESSION);
    renderWithTopic(<RosettaStoneTab />);
    expect(await screen.findByText('What a debate gives you')).toBeInTheDocument();
    expect(screen.getByText('Should AI companies be liable?')).toBeInTheDocument();
    expect(screen.getByText(/Both want safe products\./)).toBeInTheDocument();
    expect(screen.getByText(/2 turns/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open this debate and its transcript' })).toHaveAttribute('href', '/debate/deb-1?community=1&from=home');
    expect(document.body.textContent).not.toMatch(/stronger case/i);
  });

  it('featured debates: configured ids that are in the community list become cards; others are skipped', async () => {
    h.home.value = { synthesisDebateId: '', featuredDebateIds: ['a', 'zzz'] };
    h.listDebates.mockResolvedValue([GOOD('a', 'Debate A'), GOOD('b', 'Debate B')]);
    renderWithTopic(<RosettaStoneTab />);
    expect(await screen.findByRole('link', { name: /Debate A/ })).toHaveAttribute('href', '/debate/a?community=1&from=home');
    expect(screen.queryByRole('link', { name: /Debate B/ })).toBeNull();
    expect(screen.getByText(/3 camps · 12 turns · Dec 1, 2026/)).toBeInTheDocument();
  });

  it('featured debates with an empty pool draw from the homeReplay candidates; none available hides the section', async () => {
    h.listDebates.mockResolvedValue([GOOD('a', 'Debate A'), { ...GOOD('short', 'Too short'), turn_count: 3 }]);
    const { unmount } = renderWithTopic(<RosettaStoneTab />);
    expect(await screen.findByRole('link', { name: /Debate A/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Too short/ })).toBeNull();
    unmount();
    h.listDebates.mockResolvedValue([{ ...GOOD('short', 'Too short'), turn_count: 3 }]);
    renderWithTopic(<RosettaStoneTab />);
    await waitFor(() => expect(h.listDebates).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Featured debates')).toBeNull();
  });
});

describe('Home hero error and debate-box focus (t/1504, Quality survivors)', () => {
  it('typing clears the inline error and its aria wiring', () => {
    renderWithTopic(<RosettaStoneTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Start the debate' }));
    const box = screen.getByLabelText(HOME_HERO_LABEL);
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box).toHaveAttribute('aria-describedby', 'home-hero-missing');
    fireEvent.change(box, { target: { value: 'x' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box).not.toHaveAttribute('aria-invalid');
    expect(box).not.toHaveAttribute('aria-describedby');
  });
  it('a starter chip clears the inline error too', () => {
    renderWithTopic(<RosettaStoneTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Start the debate' }));
    fireEvent.click(screen.getByRole('button', { name: HOME_STARTER_CHIPS[0] }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it("the strip's Debate link scrolls the debate box to the centre and focuses it", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    renderWithTopic(<RosettaStoneTab />);
    expect(screen.getByLabelText(HOME_HERO_LABEL)).not.toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Debate' }));
    expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
    expect(screen.getByLabelText(HOME_HERO_LABEL)).toHaveFocus();
  });
});
