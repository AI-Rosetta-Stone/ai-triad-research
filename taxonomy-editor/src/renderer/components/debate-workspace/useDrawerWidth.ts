// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1365 (Design spec t/1365#1 item 1): the sources drawer's width, set from a handle on its LEFT edge. Mouse and touch
// drag (pointer events); Left/Right move the edge 16 px, Shift+arrow 64 px, Home/End go to min/max; a double-click
// resets. Min 360 px; max min(70% of the window, window minus the debate column's 480 px min). Remembered per device.
// Below 768 px the drawer is a full-width sheet and not resizable.
// Follows shared/useResizableColumns.ts (LibraryListPage) conventions, which grows to the right and has a fixed max;
// one shared hook could later serve both (note for Refactorer on t/1365#3).

import { useCallback, useEffect, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export const DRAWER_MIN = 360;
export const DRAWER_DEFAULT = 420;
export const DRAWER_STEP = 16;
export const DRAWER_BIG_STEP = 64;
/** The debate column keeps at least this much beside the drawer. */
export const DEBATE_COLUMN_MIN = 480;
/** Below this the drawer is a bottom sheet: no handle. */
export const RESIZABLE_FROM = 768;
export const DRAWER_STORAGE_KEY = 'syn-drew-width';

/** The widest the drawer may be at this window width (never under the min). */
export function drawerMax(viewport: number): number {
  return Math.max(DRAWER_MIN, Math.min(Math.round(viewport * 0.7), viewport - DEBATE_COLUMN_MIN));
}

const clampTo = (px: number, viewport: number): number => Math.min(drawerMax(viewport), Math.max(DRAWER_MIN, Math.round(px)));

const errorOf = (err: unknown) => {
  const e = err instanceof Error ? err : new Error(String(err));
  return { name: e.name, message: e.message, stack: e.stack };
};

function readSaved(): number | null {
  try {
    const raw = window.localStorage.getItem(DRAWER_STORAGE_KEY);
    if (raw === null) return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < DRAWER_MIN) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'useDrawerWidth', level: 'warn',
        message: `Discarding a bad saved sources-drawer width (${raw}); using the default`, error: { name: 'Error', message: `raw value: ${raw}` },
      });
      return null;
    }
    return n;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'useDrawerWidth', level: 'warn',
      message: 'Could not read the saved sources-drawer width; using the default', error: errorOf(err),
    });
    return null;
  }
}

function writeSaved(px: number | null): void {
  try {
    if (px === null) window.localStorage.removeItem(DRAWER_STORAGE_KEY);
    else window.localStorage.setItem(DRAWER_STORAGE_KEY, String(px));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'useDrawerWidth', level: 'warn',
      message: 'Could not save the sources-drawer width; it applies until the drawer closes', error: errorOf(err),
    });
  }
}

export interface DrawerHandleProps {
  role: 'separator';
  tabIndex: 0;
  'aria-label': string;
  'aria-orientation': 'vertical';
  'aria-valuenow': number;
  'aria-valuemin': number;
  'aria-valuemax': number;
  onPointerDown: (e: React.PointerEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  onDoubleClick: () => void;
}

/** The drawer's width (px, already clamped to this window) and, when resizable, the handle's props. */
export function useDrawerWidth(): { width: number; resizable: boolean; handleProps: DrawerHandleProps | null } {
  const [viewport, setViewport] = useState(() => window.innerWidth);
  const [saved, setSaved] = useState<number | null>(readSaved);
  const drag = useRef<{ startX: number; startPx: number; viewport: number } | null>(null);

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const width = clampTo(saved ?? DRAWER_DEFAULT, viewport);
  const resizable = viewport >= RESIZABLE_FROM;

  const commit = useCallback((px: number, vp: number) => {
    const next = clampTo(px, vp);
    setSaved(next);
    writeSaved(next);
  }, []);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    drag.current = { startX: e.clientX, startPx: width, viewport };
    let last: number | null = null;
    // The handle is on the left edge: moving the pointer LEFT widens the drawer. Saved once, on release.
    const onMove = (ev: PointerEvent) => {
      if (!drag.current) return;
      last = clampTo(drag.current.startPx + (drag.current.startX - ev.clientX), drag.current.viewport);
      setSaved(last);
    };
    const onUp = () => {
      if (last !== null) writeSaved(last);
      drag.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [width, viewport, commit]);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    const step = e.shiftKey ? DRAWER_BIG_STEP : DRAWER_STEP;
    let next: number | null = null;
    if (e.key === 'ArrowLeft') next = width + step; // the edge moves left: wider
    else if (e.key === 'ArrowRight') next = width - step;
    else if (e.key === 'Home') next = DRAWER_MIN;
    else if (e.key === 'End') next = drawerMax(viewport);
    if (next === null) return;
    e.preventDefault();
    commit(next, viewport);
  }, [width, viewport, commit]);

  const onDoubleClick = useCallback(() => { setSaved(null); writeSaved(null); }, []);

  const handleProps: DrawerHandleProps | null = resizable ? {
    role: 'separator', tabIndex: 0, 'aria-label': 'Resize sources panel', 'aria-orientation': 'vertical',
    'aria-valuenow': width, 'aria-valuemin': DRAWER_MIN, 'aria-valuemax': drawerMax(viewport),
    onPointerDown, onKeyDown, onDoubleClick,
  } : null;

  return { width, resizable, handleProps };
}
