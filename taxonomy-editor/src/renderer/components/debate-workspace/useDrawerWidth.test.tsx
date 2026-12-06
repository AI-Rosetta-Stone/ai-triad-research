// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1365 (Design spec t/1365#1 item 1): the sources drawer's left-edge resize handle.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { useDrawerWidth, drawerMax, DRAWER_MIN, DRAWER_DEFAULT, DRAWER_STORAGE_KEY } from './useDrawerWidth';

function Harness() {
  const { width, resizable, handleProps } = useDrawerWidth();
  return (
    <div data-testid="drawer" data-width={width} data-resizable={String(resizable)}>
      {handleProps && <div data-testid="handle" {...handleProps} />}
    </div>
  );
}

const setViewport = (w: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: w }); };
const width = () => Number(screen.getByTestId('drawer').getAttribute('data-width'));
const handle = () => screen.getByRole('separator', { name: 'Resize sources panel' });
const key = (k: string, shiftKey = false) => fireEvent.keyDown(handle(), { key: k, shiftKey });

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); setViewport(1280); });

describe('drawerMax (min 360; max = min(70% of the window, window - 480))', () => {
  // 2000 pins the 70% arm (Quality #6106 survivor): the two arms cross at 1600, so below that only window - 480 binds.
  it.each([[1280, 800], [1600, 1120], [2000, 1400], [900, 420], [768, 360]])('at %i px the max is %i', (vp, max) => {
    expect(drawerMax(vp)).toBe(max);
  });
});

describe('the handle (t/1365)', () => {
  it('is a focusable vertical separator with its value, min and max; default width as today', () => {
    render(<Harness />);
    const h = handle();
    expect(h.getAttribute('tabindex')).toBe('0');
    expect(h.getAttribute('aria-orientation')).toBe('vertical');
    expect(h.getAttribute('aria-valuenow')).toBe(String(DRAWER_DEFAULT));
    expect(h.getAttribute('aria-valuemin')).toBe(String(DRAWER_MIN));
    expect(h.getAttribute('aria-valuemax')).toBe('800');
  });

  it('Left widens and Right narrows by 16 px; Shift makes it 64 px; Home and End go to min and max; each is saved', () => {
    render(<Harness />);
    key('ArrowLeft'); expect(width()).toBe(436);
    key('ArrowLeft', true); expect(width()).toBe(500);
    key('ArrowRight'); expect(width()).toBe(484);
    key('ArrowRight', true); expect(width()).toBe(420);
    expect(localStorage.getItem(DRAWER_STORAGE_KEY)).toBe('420');
    key('Home'); expect(width()).toBe(360);
    key('ArrowRight'); expect(width()).toBe(360); // clamped at the min
    key('End'); expect(width()).toBe(800);
    key('ArrowLeft'); expect(width()).toBe(800); // clamped at the max
    expect(handle().getAttribute('aria-valuenow')).toBe('800');
    expect(localStorage.getItem(DRAWER_STORAGE_KEY)).toBe('800');
  });

  it('other keys do nothing', () => {
    render(<Harness />);
    key('ArrowUp'); key('a');
    expect(width()).toBe(DRAWER_DEFAULT);
    expect(localStorage.getItem(DRAWER_STORAGE_KEY)).toBeNull();
  });

  it('a drag to the left widens it, and the width is saved once, on release', () => {
    render(<Harness />);
    // The pointer down is consumed (preventDefault: no text selection or native drag under the handle). fireEvent
    // returns false when the default was prevented.
    expect(fireEvent.pointerDown(handle(), { clientX: 500 })).toBe(false);
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 400 })); });
    expect(width()).toBe(520);
    expect(localStorage.getItem(DRAWER_STORAGE_KEY)).toBeNull();
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 550 })); });
    expect(width()).toBe(370);
    act(() => { window.dispatchEvent(new MouseEvent('pointerup')); });
    expect(localStorage.getItem(DRAWER_STORAGE_KEY)).toBe('370');
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 0 })); });
    expect(width()).toBe(370); // released: no more tracking
  });

  it('a double-click resets to the default and forgets the saved width', () => {
    localStorage.setItem(DRAWER_STORAGE_KEY, '700');
    render(<Harness />);
    expect(width()).toBe(700);
    fireEvent.doubleClick(handle());
    expect(width()).toBe(DRAWER_DEFAULT);
    expect(localStorage.getItem(DRAWER_STORAGE_KEY)).toBeNull();
  });

  it('a saved width wider than this window allows is shown at the max, and is kept for a wider window', () => {
    localStorage.setItem(DRAWER_STORAGE_KEY, '1000');
    setViewport(1280);
    render(<Harness />);
    expect(width()).toBe(800);
    expect(localStorage.getItem(DRAWER_STORAGE_KEY)).toBe('1000');
    act(() => { setViewport(1600); window.dispatchEvent(new Event('resize')); });
    expect(width()).toBe(1000);
  });

  it('a bad saved width is discarded with a WARN', () => {
    localStorage.setItem(DRAWER_STORAGE_KEY, 'wide');
    render(<Harness />);
    expect(width()).toBe(DRAWER_DEFAULT);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', level: 'warn', component: 'useDrawerWidth' }));
  });

  it('a saved width below the min is discarded with a WARN: the default, not the clamp (Quality #6106 survivor)', () => {
    localStorage.setItem(DRAWER_STORAGE_KEY, '100');
    render(<Harness />);
    expect(width()).toBe(DRAWER_DEFAULT); // a clamp alone would give 360
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'useDrawerWidth', message: expect.stringContaining('(100)') }));
  });

  it('below 768 px it is a sheet: no handle, not resizable', () => {
    setViewport(767);
    render(<Harness />);
    expect(screen.getByTestId('drawer').getAttribute('data-resizable')).toBe('false');
    expect(screen.queryByRole('separator')).toBeNull();
    act(() => { setViewport(768); window.dispatchEvent(new Event('resize')); });
    expect(screen.getByRole('separator')).toBeTruthy();
  });
});

describe('persisted across a remount (t/1365, TL p/407#25)', () => {
  it('a width set by keyboard is the width the next mount opens at', () => {
    const first = render(<Harness />);
    key('ArrowLeft', true); key('ArrowLeft', true); // 420 + 128
    expect(width()).toBe(548);
    first.unmount();
    render(<Harness />);
    expect(width()).toBe(548);
    expect(handle().getAttribute('aria-valuenow')).toBe('548');
  });
});
