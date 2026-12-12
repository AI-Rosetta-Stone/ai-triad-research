// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Mutation pins (Quality, t/1936) for the gestures of one tool control (useToolActivation) and its context menu (ToolContextMenu).
// activateTool and the active/collection reads are controlled here: the hook decides WHICH mode to ask for, activateTool does the navigation.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';

const nav = vi.hoisted(() => ({ activate: vi.fn(), active: false, onCollection: false }));
vi.mock('../../navigation/activateTool', () => ({
  activateTool: nav.activate,
  createActivateDeps: (topic: unknown) => ({ topic }),
  isToolActive: () => nav.active,
  isOnCollection: () => nav.onCollection,
}));

import { useToolActivation, type ToolActivationOptions } from './useToolActivation';
import { __resetToolMemoryForTest } from '../../navigation/toolMemory';

function Control({ opts }: { opts?: ToolActivationOptions }) {
  const t = useToolActivation('debate', opts);
  return (
    <>
      <button type="button" {...t.props}>Debate</button>
      {t.extras}
    </>
  );
}
const button = () => screen.getByRole('button', { name: 'Debate' });
const media = (coarse: boolean) => ((q: string) => ({
  matches: coarse && q === '(pointer: coarse)', media: q, addEventListener: vi.fn(), removeEventListener: vi.fn(),
})) as unknown as typeof window.matchMedia;

beforeEach(() => {
  __resetToolMemoryForTest();
  nav.activate.mockClear();
  nav.active = false;
  nav.onCollection = false;
  window.matchMedia = media(false);
});
afterEach(() => { vi.useRealTimers(); });

describe('a pointer click', () => {
  it('on an inactive tool goes to the last state, even where an active click goes to the list', () => {
    nav.active = false; nav.onCollection = false;
    renderWithTopic(<Control opts={{ activeClickGoesToList: true }} />);
    fireEvent.click(button(), { detail: 1 });
    expect(nav.activate).toHaveBeenCalledWith('debate', 'last', expect.objectContaining({ topic: BUILTIN_AI_CONTEXT }));
  });

  it('on the active instance goes to the list only where an active click goes to the list', () => {
    nav.active = true; nav.onCollection = false;
    const { unmount } = renderWithTopic(<Control />);
    fireEvent.click(button(), { detail: 1 });
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'last', expect.anything());
    unmount();
    renderWithTopic(<Control opts={{ activeClickGoesToList: true }} />);
    fireEvent.click(button(), { detail: 1 });
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'collection', expect.anything());
  });

  it('on the active instance goes to the list for a coarse (touch) pointer', () => {
    window.matchMedia = media(true);
    nav.active = true; nav.onCollection = false;
    renderWithTopic(<Control />);
    fireEvent.click(button(), { detail: 1 });
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'collection', expect.anything());
  });

  it('on the active tool already on its list stays a plain activation', () => {
    nav.active = true; nav.onCollection = true;
    renderWithTopic(<Control opts={{ activeClickGoesToList: true }} />);
    fireEvent.click(button(), { detail: 1 });
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'last', expect.anything());
  });

  it('a keyboard click (detail 0) on the active instance is not the touch shortcut', () => {
    nav.active = true; nav.onCollection = false;
    renderWithTopic(<Control opts={{ activeClickGoesToList: true }} />);
    fireEvent.click(button(), { detail: 0 });
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'last', expect.anything());
  });
});

describe('Enter or Space twice quickly is a double-activation', () => {
  it('the second keyboard click inside 600 ms goes to the list; at 600 ms it is a fresh single', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    renderWithTopic(<Control />);
    fireEvent.click(button(), { detail: 0 });
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'last', expect.anything());
    vi.setSystemTime(10_599);
    fireEvent.click(button(), { detail: 0 });
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'collection', expect.anything());

    nav.activate.mockClear();
    vi.setSystemTime(20_000);
    fireEvent.click(button(), { detail: 0 });
    vi.setSystemTime(20_600);
    fireEvent.click(button(), { detail: 0 });
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'last', expect.anything());
  });

  it('the double spends the first press: a third press right after is a single again', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    renderWithTopic(<Control />);
    fireEvent.click(button(), { detail: 0 });
    vi.setSystemTime(10_100);
    fireEvent.click(button(), { detail: 0 });
    vi.setSystemTime(10_200);
    fireEvent.click(button(), { detail: 0 });
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'last', expect.anything());
  });
});

describe('Shift+Enter and Shift+Space go to the list', () => {
  it('keydown: Shift+Enter and Shift+Space go to the list and are default-prevented; other keys are left alone', () => {
    renderWithTopic(<Control />);
    expect(fireEvent.keyDown(button(), { key: 'Enter', shiftKey: true })).toBe(false);
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'collection', expect.anything());
    nav.activate.mockClear();
    expect(fireEvent.keyDown(button(), { key: ' ', shiftKey: true })).toBe(false);
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'collection', expect.anything());
    nav.activate.mockClear();
    expect(fireEvent.keyDown(button(), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(button(), { key: ' ' })).toBe(true);
    expect(fireEvent.keyDown(button(), { key: 'a', shiftKey: true })).toBe(true);
    expect(nav.activate).not.toHaveBeenCalled();
  });

  it('keyup: only Shift+Space is default-prevented (Space clicks on key-up)', () => {
    renderWithTopic(<Control />);
    expect(fireEvent.keyUp(button(), { key: ' ', shiftKey: true })).toBe(false);
    expect(fireEvent.keyUp(button(), { key: ' ' })).toBe(true);
    expect(fireEvent.keyUp(button(), { key: 'Enter', shiftKey: true })).toBe(true);
    expect(fireEvent.keyUp(button(), { key: 'a', shiftKey: true })).toBe(true);
  });
});

describe('the context menu', () => {
  const menu = () => screen.getByRole('menu');
  const rect = { left: 100, right: 180, top: 40, bottom: 80, width: 80, height: 40, x: 100, y: 40, toJSON: () => ({}) } as DOMRect;

  it('opens at the pointer for a mouse right-click', () => {
    renderWithTopic(<Control />);
    button().getBoundingClientRect = () => rect;
    fireEvent.contextMenu(button(), { clientX: 33, clientY: 77 });
    expect(menu().style.left).toBe('33px');
    expect(menu().style.top).toBe('77px');
  });

  it('opens at the corner of the control when the pointer is at 0,0 (the Menu key or Shift+F10)', () => {
    renderWithTopic(<Control />);
    button().getBoundingClientRect = () => rect;
    fireEvent.contextMenu(button(), { clientX: 0, clientY: 0 });
    expect(menu().style.left).toBe('180px');
    expect(menu().style.top).toBe('40px');
  });

  it('a pointer on one axis (x 0, y 9, or x 9, y 0) is still a pointer position', () => {
    renderWithTopic(<Control />);
    button().getBoundingClientRect = () => rect;
    fireEvent.contextMenu(button(), { clientX: 0, clientY: 9 });
    expect(menu().style.left).toBe('0px');
    expect(menu().style.top).toBe('9px');
    fireEvent.contextMenu(button(), { clientX: 9, clientY: 0 });
    expect(menu().style.left).toBe('9px');
    expect(menu().style.top).toBe('0px');
  });

  it('closes on a press outside, stays open on a press inside, closes on Escape', () => {
    renderWithTopic(<Control />);
    fireEvent.contextMenu(button(), { clientX: 5, clientY: 5 });
    fireEvent.mouseDown(screen.getByRole('menuitem'));
    expect(screen.queryByRole('menu')).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.contextMenu(button(), { clientX: 5, clientY: 5 });
    expect(screen.queryByRole('menu')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('its item goes to the list and closes', () => {
    renderWithTopic(<Control />);
    fireEvent.contextMenu(button(), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole('menuitem'));
    expect(nav.activate).toHaveBeenLastCalledWith('debate', 'collection', expect.anything());
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
