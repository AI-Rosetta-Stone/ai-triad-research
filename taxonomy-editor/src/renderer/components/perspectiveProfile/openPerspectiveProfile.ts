// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1384 (D-36 A): the ONE opener for the Perspective profile dialog. Every surface (Home strip, chip cards,
// Taxonomy header, Help) calls openPerspectiveProfile(); <PerspectiveProfileHost/> (mounted once in App) renders
// the single dialog. A module-level store keeps the opener callable from anywhere, with no provider to thread.

import { useSyncExternalStore } from 'react';
import type { PerspectiveCamp, SkepticVariant } from '@lib/electron-shared/perspectiveProfiles';

export interface PerspectiveProfileRequest {
  camp: PerspectiveCamp;
  /** Skeptic only; ignored for the other camps. */
  variant?: SkepticVariant;
}

let current: PerspectiveProfileRequest | null = null;
const listeners = new Set<() => void>();

function set(next: PerspectiveProfileRequest | null): void {
  current = next;
  listeners.forEach(l => l());
}

/** Opens the profile dialog. A second call replaces the open one (one dialog at a time). */
export function openPerspectiveProfile(req: PerspectiveProfileRequest): void {
  set({ camp: req.camp, variant: req.camp === 'skeptic' ? req.variant : undefined });
}

export function closePerspectiveProfile(): void {
  set(null);
}

export function usePerspectiveProfileRequest(): PerspectiveProfileRequest | null {
  return useSyncExternalStore(
    cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => current,
  );
}
