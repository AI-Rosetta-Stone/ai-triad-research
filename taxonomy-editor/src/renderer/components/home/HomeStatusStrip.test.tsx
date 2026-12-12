// t/1491 (t/1487 D, Quality's survivors): the status strip is how people sign in now that Home replaces the login page at '/'.
// Pins the provider links, the retry link, keyboard open/close with focus return, outside-click close, the guest-only condition,
// and the nav (Perspectives scrolls on the page; Chat/Op-Eds/Taxonomy are real links that go through goToPath).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({ goToPath: vi.fn(), auth: { value: null as null | { user: string; anonymous: boolean; idp: string } } }));
vi.mock('../../navigation/restore', () => ({ goToPath: h.goToPath }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => h.auth.value }));

import { HomeStatusStrip } from './HomeStatusStrip';
import { HOME_PERSPECTIVES_ID } from './homeSlots';

const GUEST = { user: 'anon', anonymous: true, idp: 'anonymous' };
const SIGN_IN = { name: 'Sign in to keep your work' };

beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('VITE_TARGET', 'web'); h.auth.value = GUEST; });
afterEach(() => { vi.unstubAllEnvs(); document.getElementById(HOME_PERSPECTIVES_ID)?.remove(); });

describe('sign-in menu (t/1491)', () => {
  it('the three providers go to the fresh-login routes, with no return parameter', async () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    await userEvent.click(screen.getByRole('button', SIGN_IN));
    expect(screen.getByRole('menuitem', { name: 'GitHub' })).toHaveAttribute('href', '/api/auth/fresh-login/github');
    expect(screen.getByRole('menuitem', { name: 'Google' })).toHaveAttribute('href', '/api/auth/fresh-login/google');
    expect(screen.getByRole('menuitem', { name: 'Microsoft' })).toHaveAttribute('href', '/api/auth/fresh-login/aad');
  });

  it("'Clear session and retry' is the logout route", async () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    await userEvent.click(screen.getByRole('button', SIGN_IN));
    expect(screen.getByRole('menuitem', { name: /Clear session and retry/ })).toHaveAttribute('href', '/api/auth/logout');
  });

  it('the button reports its state: closed, then open, with menu semantics', async () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    const btn = screen.getByRole('button', SIGN_IN);
    expect(btn).toHaveAttribute('aria-haspopup', 'menu');
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).toBeNull();
    await userEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('opens from the keyboard, and Escape closes it and returns focus to the button', async () => {
    const user = userEvent.setup();
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    await user.tab(); // Debate
    const btn = screen.getByRole('button', SIGN_IN);
    btn.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.tab(); // into the menu
    expect(screen.getByRole('menuitem', { name: 'GitHub' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(btn).toHaveFocus();
  });

  it('ArrowDown on the button opens the menu and moves into it; arrows cycle the items (t/1492)', async () => {
    const user = userEvent.setup();
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    screen.getByRole('button', SIGN_IN).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'GitHub' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Google' })).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(screen.getAllByRole('menuitem').at(-1)).toHaveFocus(); // wraps from the first item to the last
  });

  it('a click outside closes it; a click inside does not', async () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    await userEvent.click(screen.getByRole('button', SIGN_IN));
    fireEvent.mouseDown(screen.getByRole('menu'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('the guest chip and the button show for a guest on web', () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    expect(screen.getByText('Guest · nothing is saved')).toBeInTheDocument();
    expect(screen.getByRole('button', SIGN_IN)).toBeInTheDocument();
  });

  it.each([
    ['signed in', () => { h.auth.value = { user: 'a@b', anonymous: false, idp: 'github' }; }],
    ['auth not loaded yet', () => { h.auth.value = null; }],
    ['the desktop build (no anonymous mode)', () => { vi.stubEnv('VITE_TARGET', 'electron'); }],
  ])('neither the chip nor the button shows when %s', (_n, arrange) => {
    arrange();
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    expect(screen.queryByText('Guest · nothing is saved')).toBeNull();
    expect(screen.queryByRole('button', SIGN_IN)).toBeNull();
  });
});

describe('strip nav (t/1491)', () => {
  it("'Debate' calls onDebate", async () => {
    const onDebate = vi.fn();
    renderWithTopic(<HomeStatusStrip onDebate={onDebate} />);
    await userEvent.click(screen.getByRole('button', { name: 'Debate' }));
    expect(onDebate).toHaveBeenCalledTimes(1);
  });

  it("'Perspectives' scrolls to the Meet the perspectives section on the page and does not navigate", async () => {
    const section = document.createElement('section');
    section.id = HOME_PERSPECTIVES_ID;
    section.scrollIntoView = vi.fn();
    document.body.appendChild(section);
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Perspectives' }));
    expect(section.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(h.goToPath).not.toHaveBeenCalled();
  });

  it('Chat, Op-Eds and Taxonomy are real links that go through goToPath on a plain click', async () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    const chat = screen.getByRole('link', { name: 'Chat' });
    expect(chat).toHaveAttribute('href', '/chat');
    await userEvent.click(chat);
    expect(h.goToPath).toHaveBeenLastCalledWith(BUILTIN_AI_CONTEXT, '/chat');
    await userEvent.click(screen.getByRole('link', { name: 'Op-Eds' }));
    expect(h.goToPath).toHaveBeenLastCalledWith(BUILTIN_AI_CONTEXT, '/opeds');
    await userEvent.click(screen.getByRole('link', { name: 'Taxonomy' }));
    expect(h.goToPath).toHaveBeenLastCalledWith(BUILTIN_AI_CONTEXT, '/taxonomy/acc');
  });

  it('a ctrl-click is left to the browser (new tab): no goToPath', () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    fireEvent.click(screen.getByRole('link', { name: 'Chat' }), { ctrlKey: true });
    expect(h.goToPath).not.toHaveBeenCalled();
  });

  it('the update chip slot is in the strip', () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    expect(document.getElementById('home-update-slot')).not.toBeNull();
  });
});

describe('sign-in menu details (t/1504, Quality survivors from #6217)', () => {
  it('ArrowDown on the closed button is default-prevented (the page does not scroll); ArrowUp on it is not', () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    const btn = screen.getByRole('button', SIGN_IN);
    expect(fireEvent.keyDown(btn, { key: 'ArrowUp' })).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(fireEvent.keyDown(btn, { key: 'ArrowDown' })).toBe(false);
  });
  it('ArrowUp inside the open menu is default-prevented and moves to the previous item', async () => {
    const user = userEvent.setup();
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    screen.getByRole('button', SIGN_IN).focus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Google' })).toHaveFocus();
    expect(fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Google' }), { key: 'ArrowUp' })).toBe(false);
    expect(screen.getByRole('menuitem', { name: 'GitHub' })).toHaveFocus();
  });
  it('the button carries both the long label and the short Sign in label (the short one is hidden from the accessibility tree)', () => {
    renderWithTopic(<HomeStatusStrip onDebate={() => {}} />);
    const btn = screen.getByRole('button', SIGN_IN);
    expect(btn.querySelector('.home-strip-signin-long')).toHaveTextContent('Sign in to keep your work');
    const short = btn.querySelector('.home-strip-signin-short');
    expect(short).toHaveTextContent(/^Sign in$/);
    expect(short).toHaveAttribute('aria-hidden', 'true');
  });
});
