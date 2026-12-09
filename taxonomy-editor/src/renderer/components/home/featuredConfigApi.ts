// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1708 (Design docs/ux/home-featured-debates-editor.md §5): read and write home.featuredDebateIds through GET and PUT /api/admin/config.
// The PUT writes the WHOLE config, so a stale read could overwrite another admin's change to OTHER settings. Two guards (TL p/10#885):
//   1. Client: opening the dialog does a GET and remembers its lastModified; Save re-reads right before the write and refuses if it moved.
//   2. Server (t/1710, #6449): the PUT carries { config, expectedLastModified } from that second read; the server refuses a mismatch with 409 config_conflict.
// Only home.featuredDebateIds changes: the write is built from the FRESH read.
import { bridgeGet, bridgePut } from '../../bridge/web-bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { ConfigState } from '../../hooks/useRuntimeConfigStore';

export const CONFLICT_MESSAGE = 'Settings changed since you opened this; reopen and try again.';
export const PERMISSION_MESSAGE = "You don't have permission to change the featured debates.";
export const SAVE_FAILED_MESSAGE = "Couldn't save the featured debates. Try again.";

export interface ConfigSnapshot { featuredDebateIds: string[]; lastModified: string | null; fileExists: boolean }

export type SaveOutcome =
  | { ok: true }
  | { ok: false; kind: 'conflict' | 'permission' | 'failed'; message: string };

const ids = (state: ConfigState): string[] => {
  const raw = (state.config as { home?: { featuredDebateIds?: unknown } }).home?.featuredDebateIds;
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && x !== '') : [];
};

export async function readFeaturedConfig(): Promise<ConfigSnapshot> {
  const state = await bridgeGet<ConfigState>('/api/admin/config');
  return { featuredDebateIds: ids(state), lastModified: state.lastModified ?? null, fileExists: state.fileExists !== false };
}

/** The version of a read. A file that exists but reports no lastModified cannot be compared, so it is never "the same". */
function sameVersion(a: ConfigSnapshot, b: ConfigSnapshot): boolean {
  if (a.fileExists !== b.fileExists) return false;
  if (!a.fileExists) return true;
  return a.lastModified !== null && a.lastModified === b.lastModified;
}

const httpStatus = (err: unknown): number | undefined => (err as { httpStatus?: number } | null)?.httpStatus;
const problemOf = (err: unknown): string => String((err as { problem?: unknown } | null)?.problem ?? err);

export function classifySaveError(err: unknown): { kind: 'conflict' | 'permission' | 'failed'; message: string } {
  const status = httpStatus(err);
  if (status === 409 && problemOf(err).includes('config_conflict')) return { kind: 'conflict', message: CONFLICT_MESSAGE };
  if (status === 401 || status === 403) return { kind: 'permission', message: PERMISSION_MESSAGE };
  return { kind: 'failed', message: SAVE_FAILED_MESSAGE };
}

/** `opened` is the snapshot taken when the dialog opened. Never throws: every failure is an outcome the dialog shows. */
export async function saveFeaturedIds(selected: readonly string[], opened: ConfigSnapshot): Promise<SaveOutcome> {
  try {
    const state = await bridgeGet<ConfigState>('/api/admin/config');
    const fresh: ConfigSnapshot = { featuredDebateIds: ids(state), lastModified: state.lastModified ?? null, fileExists: state.fileExists !== false };
    if (!sameVersion(opened, fresh)) return { ok: false, kind: 'conflict', message: CONFLICT_MESSAGE };
    const config = structuredClone(state.config) as unknown as { home?: Record<string, unknown> };
    config.home = { ...(config.home ?? {}), featuredDebateIds: [...selected] };
    await bridgePut('/api/admin/config', { config, expectedLastModified: fresh.fileExists ? fresh.lastModified : null });
    return { ok: true };
  } catch (err) {
    const outcome = classifySaveError(err);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'home-featured-editor', level: outcome.kind === 'failed' ? 'error' : 'warn', message: `Featured debates save failed (${outcome.kind})`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return { ok: false, ...outcome };
  }
}
