// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { z } from 'zod';
import { BUILTIN_AI_MANIFEST } from '../../../lib/topic/builtinAi.js';

// IPC input schemas for high-risk handlers. Extracted from ipcHandlers.ts so they
// can be unit-tested directly (ipcHandlers imports Electron and can't load in vitest).

/** The taxonomy file keys of a topic: its camp keys and situations; the AI topic also has the legacy cross_cutting (t/3121). */
export function createValidPov(topic: { id: string; campKeys: readonly string[] }) {
  return z.enum([...topic.campKeys, 'situations', ...(topic.id === BUILTIN_AI_MANIFEST.topic.id ? ['cross_cutting'] : [])] as [string, ...string[]]);
}

export const SafePath = z.string().min(1).max(500);

/**
 * Node ID validator. Accepts:
 *  - `{pov}-{category}-NNN` (e.g. `acc-belief-001`)
 *  - `sit-NNN` — situations (formerly cross-cutting `cc-NNN`; migrated t/1308, mapping: `taxonomy/Origin/cc-to-sit-mapping.json`)
 *  - `pol-NNN` — policy actions
 *
 * `cc-` is no longer accepted — removed in t/1316 Phase 2 after the cc→sit migration applied.
 */
export const NodeId = z.string().regex(/^[a-z]{2,3}-[a-z]+-\d{3}$|^sit-\d{3}$|^pol-\d{3}$/);

/**
 * Node-delete audit log entry (t/3859). Deliberately STRUCTURAL ONLY — non-empty strings and
 * non-negative integers — not NodeId/VALID_POV's stricter format/enum checks. This is an
 * always-on audit trail whose entire point is never silently failing to record; validating
 * against the stricter id/pov vocabularies would mean a future taxonomy id format or a new pov
 * value silently drops the entry instead of logging it (the exact failure mode t/3852 exists to
 * prevent, one layer up).
 */
export const NodeDeleteLogEntrySchema = z.object({
  nodeId: z.string().min(1),
  pov: z.string().min(1),
  label: z.string().min(1),
  user: z.string().min(1),
  danglingEdges: z.number().int().nonnegative(),
  danglingSituationRefs: z.number().int().nonnegative(),
  danglingChildren: z.number().int().nonnegative(),
});
