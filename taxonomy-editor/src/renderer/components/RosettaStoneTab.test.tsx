// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4543: the Rosetta Stone tool is the app's launch view (PI decision, t/4541#1). These
// tests cover the content that replaces the retired OnboardingTour and the hand-off into
// each other tool via the feature cards.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { usePreferencesStore } from '../store/preferencesStore';

const mockSetActiveTab = vi.fn();
const mockOpenSettings = vi.fn();
// vi.mock's factory below runs hoisted above this file's other const declarations, so a plain
// `const mockOpenExternal = vi.fn()` referenced directly inside it (not behind a closure, unlike
// the two selectors above) hits the TDZ — vi.hoisted() initializes it before the mock runs.
const { mockOpenExternal, mockCount, mockRecord } = vi.hoisted(() => ({ mockOpenExternal: vi.fn(), mockCount: vi.fn(), mockRecord: vi.fn() }));

vi.mock('../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (selector: (s: { setActiveTab: typeof mockSetActiveTab }) => unknown) =>
    selector({ setActiveTab: mockSetActiveTab }),
}));

vi.mock('../hooks/useSettingsDialog', () => ({
  useSettingsDialog: (selector: (s: { open: typeof mockOpenSettings }) => unknown) =>
    selector({ open: mockOpenSettings }),
}));

vi.mock('@bridge', () => ({ api: { openExternal: mockOpenExternal, getCorpusSourceCount: mockCount, listCommunityDebates: mockListDebates, listDebateSessions: mockListLocal }, isElectronMode: () => mockElectron() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord }) }));
const { mockGoToPath, mockListDebates, mockListLocal, mockElectron } = vi.hoisted(() => ({ mockGoToPath: vi.fn(), mockListDebates: vi.fn(), mockListLocal: vi.fn(), mockElectron: vi.fn() }));
vi.mock('../navigation/restore', () => ({ goToPath: mockGoToPath }));

import { RosettaStoneTab } from './RosettaStoneTab';
import { openedFromHome, clearOpenedFromHome, HOME_REPLAY_SESSION_KEY } from './homeReplay';
import { HOME_INTRO, HOME_SPECIMEN_LINK, HOME_ASK_YOUR_OWN } from '@lib/electron-shared/introCopy';

/** t/4739: the tagline lines and the coda are split across text nodes and <strong> elements,
 *  so `getByText('…')` can't match them. Match the element of the given selector whose full
 *  textContent is `text`. */
function getByFullText(text: string, selector: string): HTMLElement {
  return screen.getByText((_, el) => !!el && el.matches(selector) && el.textContent === text);
}
const TAGLINE_LINE = '.rosetta-tab-tagline > span';
const CODA = '.rosetta-tab-specimen-coda';

const GOOD_DEBATE = { id: 'deb-good', title: 'T', created_at: '', updated_at: '', phase: 'closed', turn_count: 12, camps: ['acc', 'saf', 'skp'] };
const HOME_PATH = '/debate/deb-good?community=1&from=home';

describe('RosettaStoneTab (t/4543)', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ viewMode: 'advanced' }); // t/1283: Ask a Question shows in Advanced only; Simple is tested below
    mockSetActiveTab.mockClear();
    mockOpenSettings.mockClear();
    mockOpenExternal.mockClear();
    mockGoToPath.mockClear();
    mockRecord.mockClear();
    mockCount.mockReset().mockResolvedValue(null);
    sessionStorage.clear();
    mockListDebates.mockReset().mockResolvedValue([GOOD_DEBATE]);
    mockListLocal.mockReset().mockResolvedValue([]);
    mockElectron.mockReset().mockReturnValue(false);
  });

  it('renders the hero title and the specimen question with all three POV voices', () => {
    render(<RosettaStoneTab />);
    expect(screen.getByText('AI Rosetta Stone')).toBeInTheDocument();
    expect(screen.getByText(/Should frontier AI development slow down\?/)).toBeInTheDocument();
    // t/1385: the perspectives strip also names the three, so the specimen's voices are read inside the specimen card.
    const specimen = within(document.querySelector('.rosetta-tab-specimen') as HTMLElement);
    expect(specimen.getByText('Accelerationist')).toBeInTheDocument();
    expect(specimen.getByText('Safetyist')).toBeInTheDocument();
    expect(specimen.getByText('Skeptic')).toBeInTheDocument();
  });

  // t/4632: PI asked to remove the eyebrow, move the tagline beside the title, and add a
  // closing line below the Skeptic row. Title/tagline text itself is unchanged.
  // Note: t/4808 updated INTRO_EYEBROW in introCopy.ts, but RosettaStoneTab doesn't render it
  // (t/4632 removed the eyebrow component entirely from this tab).
  it('t/4632: has no eyebrow, keeps the title and tagline text, and shows the specimen coda', () => {
    render(<RosettaStoneTab />);
    expect(screen.getByText('AI Rosetta Stone')).toBeInTheDocument();
    // t/4739: caps → bold, lowercase.
    expect(getByFullText('The goal is not to provide answers.', TAGLINE_LINE)).toBeInTheDocument();
    expect(getByFullText('The goal is to provoke thinking.', TAGLINE_LINE)).toBeInTheDocument();
    expect(getByFullText('The issue isn’t what was said, but why.', CODA)).toBeInTheDocument();
  });

  it('t/4739: bolds "not"/"provide answers"/"provoke thinking" in the tagline and "what"/"why" in the coda', () => {
    render(<RosettaStoneTab />);
    const tagline = getByFullText('The goal is not to provide answers.', TAGLINE_LINE).closest('.rosetta-tab-tagline');
    const taglineStrongs = within(tagline as HTMLElement).getAllByText((_, el) => el?.tagName === 'STRONG').map(el => el.textContent);
    expect(taglineStrongs).toEqual(['not', 'provide answers', 'provoke thinking']);

    const coda = getByFullText('The issue isn’t what was said, but why.', CODA);
    const codaStrongs = within(coda).getAllByText((_, el) => el?.tagName === 'STRONG').map(el => el.textContent);
    expect(codaStrongs).toEqual(['what', 'why']);
  });

  it('t/4739: bolds "AI Rosetta Stone tool" in the who-it\'s-for paragraph', () => {
    render(<RosettaStoneTab />);
    const intro = screen.getByText(/is a multi-perspective research tool/);
    expect(intro.querySelector('strong')?.textContent).toBe('AI Rosetta Stone tool');
    expect(screen.queryByText(/^AI Triad Research is a multi-perspective/)).not.toBeInTheDocument();
  });

  it('t/4632: the coda renders after the Skeptic row, inside the specimen card', () => {
    render(<RosettaStoneTab />);
    const skeptic = within(document.querySelector('.rosetta-tab-specimen') as HTMLElement).getByText('Skeptic').closest('li');
    const specimen = skeptic!.closest('.rosetta-tab-specimen');
    const coda = getByFullText('The issue isn’t what was said, but why.', CODA);
    expect(specimen).toContainElement(coda);
    const children = Array.from(specimen!.children);
    const voicesList = skeptic!.closest('ul');
    // coda is itself a direct child of specimen (not wrapped), so compare it directly —
    // not coda.parentElement, which is specimen and therefore never a child of itself.
    expect(children.indexOf(voicesList!)).toBeLessThan(children.indexOf(coda));
  });

  it('t/1192: orders title, introduction, how it works, specimen, task cards, Who it’s for (collapsed), More', () => {
    const { container } = render(<RosettaStoneTab />);
    const pos = (sel: string) => {
      const el = container.querySelector(sel);
      expect(el, sel).not.toBeNull();
      return Array.from(container.querySelectorAll('*')).indexOf(el as Element);
    };
    const order = ['.rosetta-tab-title', '.rosetta-tab-intro', '.rosetta-tab-how', '.perspective-strip', '.rosetta-tab-specimen', '.rosetta-tab-cards', '.rosetta-tab-whofor', '#rosetta-tab-more-body'].map(pos);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(screen.getByText(HOME_INTRO)).toBeInTheDocument();
  });

  it('t/1192: shows three how-it-works steps (Ask, Compare, Explore) as an ordered list', () => {
    const { container } = render(<RosettaStoneTab />);
    const steps = Array.from(container.querySelectorAll('ol.rosetta-tab-steps > li')).map(li => li.querySelector('strong')?.textContent);
    expect(steps).toEqual(['Ask', 'Compare', 'Explore']);
  });

  it('t/1382: the specimen link opens a community debate picked from the list (not a fixed id), and the second link goes to Ask a Question', async () => {
    render(<RosettaStoneTab />);
    const link = await screen.findByRole('link', { name: HOME_SPECIMEN_LINK });
    expect(link.getAttribute('href')).toBe(HOME_PATH); // a real link: openable in a new tab, copyable
    expect(sessionStorage.getItem(HOME_REPLAY_SESSION_KEY)).toBe('deb-good');
    await userEvent.click(link);
    expect(mockGoToPath).toHaveBeenCalledWith(HOME_PATH);
    expect(openedFromHome('')).toBe(true); // the in-app click is remembered, for the 'example' bar on the debate
    clearOpenedFromHome();
    mockGoToPath.mockClear();
    fireEvent.click(link, { ctrlKey: true }); // a modified click keeps the browser's default (a new tab)
    fireEvent.click(link, { metaKey: true });
    fireEvent.click(link, { shiftKey: true });
    fireEvent.click(link, { button: 1 });
    expect(mockGoToPath).not.toHaveBeenCalled();
    // a plain click is handled in the app: its default (a full page load) is prevented; a modified one is not
    expect(fireEvent.click(link)).toBe(false);
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: HOME_ASK_YOUR_OWN }));
    expect(mockSetActiveTab).toHaveBeenCalledWith('inquiry');
  });

  it('t/1382 (TL p/157#62): on the desktop the link comes from the local debate list and opens the reader\'s own debate (no community=1)', async () => {
    mockElectron.mockReturnValue(true);
    mockListLocal.mockResolvedValue([{ ...GOOD_DEBATE, id: 'local-1' }, { ...GOOD_DEBATE, id: 'local-2', phase: 'setup' }]);
    render(<RosettaStoneTab />);
    const link = await screen.findByRole('link', { name: HOME_SPECIMEN_LINK });
    expect(link.getAttribute('href')).toBe('/debate/local-1?from=home');
    expect(mockListDebates).not.toHaveBeenCalled(); // the community list is not used on the desktop
    await userEvent.click(link);
    expect(mockGoToPath).toHaveBeenCalledWith('/debate/local-1?from=home');
  });

  it('t/1382: a desktop with no qualifying local debate hides the link and logs a WARN naming the local list', async () => {
    mockElectron.mockReturnValue(true);
    mockListLocal.mockResolvedValue([{ ...GOOD_DEBATE, turn_count: 4 }]);
    render(<RosettaStoneTab />);
    await screen.findByRole('button', { name: HOME_ASK_YOUR_OWN });
    await vi.waitFor(() => expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'home-replay', message: expect.stringContaining('local debates') })));
    expect(screen.queryByRole('link', { name: HOME_SPECIMEN_LINK })).toBeNull();
  });

  it('t/1382: with no candidate the specimen row has no replay link at all, so no click can navigate or set the Home flag', async () => {
    clearOpenedFromHome();
    mockListDebates.mockResolvedValue([]);
    render(<RosettaStoneTab />);
    await screen.findByRole('button', { name: HOME_ASK_YOUR_OWN });
    await vi.waitFor(() => expect(mockRecord).toHaveBeenCalled());
    expect(document.querySelector('.rosetta-tab-specimen-links a')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: HOME_ASK_YOUR_OWN }));
    expect(mockGoToPath).not.toHaveBeenCalled();
    expect(openedFromHome('')).toBe(false);
  });

  it('t/1382: the pick is kept for the session: a second render reuses it and does not fetch the list again', async () => {
    sessionStorage.setItem(HOME_REPLAY_SESSION_KEY, 'deb-kept');
    render(<RosettaStoneTab />);
    const link = await screen.findByRole('link', { name: HOME_SPECIMEN_LINK });
    expect(link.getAttribute('href')).toBe('/debate/deb-kept?community=1&from=home');
    expect(mockListDebates).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty list', () => mockListDebates.mockResolvedValue([])],
    ['no debate that qualifies', () => mockListDebates.mockResolvedValue([{ ...GOOD_DEBATE, phase: 'running' }, { ...GOOD_DEBATE, turn_count: 9 }, { ...GOOD_DEBATE, camps: ['acc', 'saf'] }])],
    ['a failed load', () => mockListDebates.mockRejectedValue(new Error('offline'))],
  ])('t/1382: %s hides the specimen link (no dead link) and logs a WARN; the other link stays', async (_name, arrange) => {
    arrange();
    render(<RosettaStoneTab />);
    await screen.findByRole('button', { name: HOME_ASK_YOUR_OWN });
    await vi.waitFor(() => expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'home-replay' })));
    expect(screen.queryByRole('link', { name: HOME_SPECIMEN_LINK })).toBeNull();
    expect(sessionStorage.getItem(HOME_REPLAY_SESSION_KEY)).toBeNull();
  });

  it('t/1192: only the Debate card says Start here', () => {
    const { container } = render(<RosettaStoneTab />);
    const labels = Array.from(container.querySelectorAll('.rosetta-tab-start-label'));
    expect(labels).toHaveLength(1);
    expect(labels[0].closest('.rosetta-tab-card')?.querySelector('h3')?.textContent).toBe('Run AI Debates');
  });

  it('t/1192: Who it’s for is one collapsed disclosure that opens in place and closes again', async () => {
    render(<RosettaStoneTab />);
    const toggle = screen.getByRole('button', { name: /Who it’s for/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('rosetta-tab-whofor-body')?.hidden).toBe(true);
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('rosetta-tab-whofor-body')?.hidden).toBe(false);
    await userEvent.click(toggle);
    expect(document.getElementById('rosetta-tab-whofor-body')?.hidden).toBe(true);
  });

  it('lists all 7 candidate users verbatim (PI follow-up request)', () => {
    render(<RosettaStoneTab />);
    expect(screen.getByText('Policy makers / congressional staff')).toBeInTheDocument();
    expect(screen.getByText('Journalists covering AI policy')).toBeInTheDocument();
    expect(screen.getByText('Academic researchers (AI safety/governance)')).toBeInTheDocument();
    expect(screen.getByText('Think tank analysts')).toBeInTheDocument();
    expect(screen.getByText(/AI lab policy.*trust.*safety teams/)).toBeInTheDocument();
    expect(screen.getByText('Educators / debate coaches')).toBeInTheDocument();
    expect(screen.getByText('Grant-makers / philanthropy program officers')).toBeInTheDocument();
  });

  it('t/1283: the four task cards are Debate, Chat, Op-Ed Studies, Taxonomy; More holds Ask a Question first, then Download Dataset, Bring Your Own AI Key, User Survey', () => {
    const { container } = render(<RosettaStoneTab />);
    const [tasks, more] = Array.from(container.querySelectorAll('.rosetta-tab-cards')) as HTMLElement[];
    const h3 = (el: HTMLElement) => within(el).getAllByRole('heading', { level: 3, hidden: true }).map(h => h.textContent);
    expect(h3(tasks)).toEqual(['Run AI Debates', 'Chat with Perspectives', 'Op-Ed Studies', 'Explore the Taxonomy']);
    expect(h3(more)).toEqual(['Ask a Question', 'Download Dataset', 'Bring Your Own AI Key', 'User Survey']);
  });

  it('t/1283: More is one collapsed disclosure labelled with a count, and opens in place (Ask a Question inside)', async () => {
    render(<RosettaStoneTab />);
    const toggle = screen.getByRole('button', { name: /^More\s*\(4\)/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe('rosetta-tab-more-body');
    expect(document.getElementById('rosetta-tab-more-body')?.hidden).toBe(true);
    expect(screen.queryByRole('button', { name: 'Open Ask a Question' })).toBeNull(); // hidden content is not exposed
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Open Ask a Question' })).toBeInTheDocument();
  });

  it('routes the User Survey card to the survey via openExternal, with its image', async () => {
    render(<RosettaStoneTab />);
    await userEvent.click(screen.getByRole('button', { name: /^More/ }));
    expect(screen.getByAltText(/System Demonstration Feedback/)).toHaveAttribute('src', expect.stringMatching(/onboarding\/onboarding-survey\.png$/));
    await userEvent.click(screen.getByRole('button', { name: 'Take the Survey' }));
    expect(mockOpenExternal).toHaveBeenCalledWith('https://jsnover.com/Survey');
    expect(mockSetActiveTab).not.toHaveBeenCalled();
  });

  it('routes the Download Dataset card to the ai-triad-data GitHub repo via openExternal', async () => {
    render(<RosettaStoneTab />);
    await userEvent.click(screen.getByRole('button', { name: /^More/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Open GitHub' }));
    expect(mockOpenExternal).toHaveBeenCalledWith('https://github.com/AI-Rosetta-Stone/ai-triad-data');
    expect(mockSetActiveTab).not.toHaveBeenCalled();
  });

  it('routes the Chat card to the chat tab', async () => {
    render(<RosettaStoneTab />);
    await userEvent.click(screen.getByRole('button', { name: 'Open Chat' }));
    expect(mockSetActiveTab).toHaveBeenCalledWith('chat');
  });

  it('routes the Taxonomy card to the accelerationist tab', async () => {
    render(<RosettaStoneTab />);
    await userEvent.click(screen.getByRole('button', { name: 'Open Taxonomy' }));
    expect(mockSetActiveTab).toHaveBeenCalledWith('accelerationist');
  });

  it('routes the Bring Your Own AI Key card to Settings → API Keys, not a tab switch', async () => {
    render(<RosettaStoneTab />);
    await userEvent.click(screen.getByRole('button', { name: /^More/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(mockOpenSettings).toHaveBeenCalledWith('apiKeys');
    expect(mockSetActiveTab).not.toHaveBeenCalled();
  });

  it('t/1189/t/1194: the card text and image alts say perspective, not camp or POV character', () => {
    const { container } = render(<RosettaStoneTab />);
    const text = container.textContent ?? '';
    const alts = Array.from(container.querySelectorAll('img')).map(i => i.alt).join(' ');
    expect(`${text} ${alts}`).not.toMatch(/\bcamps?\b|POV character/i);
  });

  it('D-16 (t/1194#9): the journalists line is the PI wording, with no balanced / citeable claim', () => {
    render(<RosettaStoneTab />);
    expect(screen.getByText('Generate framing for a story from three perspectives, with the sources recorded for each position.')).toBeInTheDocument();
    expect(screen.queryByText(/balanced framing|citeable/)).toBeNull();
  });

  // t/1217: Home's live corpus count comes only from the server route; it never shows '0' or a guess.
  describe('live source count (t/1217)', () => {
    it('shows the number from the route, grouped, under the steps', async () => {
      mockCount.mockResolvedValue({ count: 883 });
      const { container } = render(<RosettaStoneTab />);
      expect(await screen.findByText('883 source documents')).toBeInTheDocument();
      const how = container.querySelector('.rosetta-tab-how')!;
      const line = container.querySelector('.rosetta-tab-corpus-count')!;
      expect(how.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('groups thousands in the number (t/1303)', async () => {
      mockCount.mockResolvedValue({ count: 1234 });
      render(<RosettaStoneTab />);
      expect(await screen.findByText('1,234 source documents')).toBeInTheDocument();
    });

    it('shows nothing and records nothing when this build has no route (desktop: null)', async () => {
      mockCount.mockResolvedValue(null);
      const { container } = render(<RosettaStoneTab />);
      await vi.waitFor(() => expect(mockCount).toHaveBeenCalled());
      expect(container.querySelector('.rosetta-tab-corpus-count')).toBeNull();
      expect(mockRecord).not.toHaveBeenCalled();
    });

    it.each([0, -1, 3.5, Number.NaN])('shows nothing and records a WARN for an unusable count (%s)', async (bad) => {
      mockCount.mockResolvedValue({ count: bad });
      const { container } = render(<RosettaStoneTab />);
      await vi.waitFor(() => expect(mockRecord).toHaveBeenCalled());
      expect(container.querySelector('.rosetta-tab-corpus-count')).toBeNull();
      expect(mockRecord.mock.calls[0][0]).toMatchObject({ type: 'system.error', level: 'warn', component: 'rosetta-stone-home' });
    });

    it('shows nothing and records a WARN when the server reports the count unavailable', async () => {
      mockCount.mockResolvedValue({ unavailable: true });
      const { container } = render(<RosettaStoneTab />);
      await vi.waitFor(() => expect(mockRecord).toHaveBeenCalled());
      expect(container.querySelector('.rosetta-tab-corpus-count')).toBeNull();
      expect(mockRecord.mock.calls[0][0].message).toContain('unavailable on the server');
    });

    it('shows nothing and records a WARN when the request fails', async () => {
      mockCount.mockRejectedValue(new Error('boom'));
      const { container } = render(<RosettaStoneTab />);
      await vi.waitFor(() => expect(mockRecord).toHaveBeenCalled());
      expect(container.querySelector('.rosetta-tab-corpus-count')).toBeNull();
      expect(mockRecord.mock.calls[0][0]).toMatchObject({ level: 'warn', error: { message: 'Error: boom' } });
    });
  });

  // t/1295: CSS-only (jsdom loads no stylesheet), so pin the rule in the source.
  it('drops the card preview images below 500 px (t/1295)', () => {
    const css = readFileSync(join(__dirname, 'RosettaStoneTab.css'), 'utf8');
    expect(css).toMatch(/@media \(max-width: 499px\) \{\s*\.rosetta-tab-card-image \{ display: none; \}/);
  });

  // t/1283 (PI D-20): Ask a Question never shows in Simple view.
  describe('Simple view (t/1283, D-20)', () => {
    beforeEach(() => { usePreferencesStore.setState({ viewMode: 'simple' }); });

    it('hides the Ask your own question link, the Ask a Question card and counts More without it', async () => {
      render(<RosettaStoneTab />);
      expect(screen.queryByRole('button', { name: HOME_ASK_YOUR_OWN })).toBeNull();
      const toggle = screen.getByRole('button', { name: /^More\s*\(3\)/ });
      await userEvent.click(toggle);
      expect(screen.queryByRole('button', { name: 'Open Ask a Question' })).toBeNull();
      expect(screen.queryByText('Ask a Question')).toBeNull();
    });

    it('uses Documentation’s Simple intro and step 1 (t/1283#9), with no Ask step and a ‘Now try Debate’ link', async () => {
      const { container } = render(<RosettaStoneTab />);
      expect(screen.queryByText(HOME_INTRO)).toBeNull();
      expect(container.querySelector('.rosetta-tab-intro')?.textContent).toContain('Open a debate and see how three perspectives');
      expect(container.querySelector('.rosetta-tab-intro')?.textContent).not.toMatch(/\bask\b/i);
      const steps = Array.from(container.querySelectorAll('ol.rosetta-tab-steps > li strong')).map(s => s.textContent);
      expect(steps[0]).toBe('Pick');
      await userEvent.click(screen.getByRole('button', { name: 'Now try Debate' }));
      expect(mockSetActiveTab).toHaveBeenCalledWith('debate');
    });
  });
});
