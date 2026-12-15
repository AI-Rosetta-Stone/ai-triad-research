// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2249 (t/2243): the 'get-debate-lead-image' IPC channel, the desktop read of a debate's stored lead image. The renderer sends ONLY the
// debate id; the record (lead_image: type, size, hash, blob key) comes from the debate session on disk, never from the renderer. Read-only.
//
//   no lead_image on the debate, or an invalid record, or the stored file is gone  -> null (a warning is recorded for the last two)
//   a refusal (wrong key, size, content type or SHA-256)                           -> rejects with readLeadImage's ActionableError (recorded)
//   otherwise                                                                      -> { image } (a data URI; width, height, alt and credit come from the session's lead_image)
// Attribution text is the views' business: leadImageCredit(session.lead_image).

import path from 'path';

import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { readLeadImage } from '../../../../lib/debate/leadImage.js';
import { validateLeadImage } from '../../../../lib/debate/leadImageCredit.js';
import { loadDebateSession } from '../debateIO.js';
import { getDataRootPath } from '../fileIO.js';
import { createDesktopLeadImageStore } from '../leadImageStore.js';
import { trustedHandle } from './trustedHandle.js';

export interface DesktopLeadImage { image: string }

const warn = (message: string): void => {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-lead-image', level: 'warn', message });
};

/** The lead image of debate `debateId` read from `<debatesDir>`, or null. Exported for the tests; the channel wraps it. */
export async function getDebateLeadImage(debateId: unknown, debatesDir: string): Promise<DesktopLeadImage | null> {
  if (typeof debateId !== 'string') throw new TypeError(`getDebateLeadImage: the debate id must be a string, got ${typeof debateId}`);
  const session = await loadDebateSession(debateId) as { lead_image?: unknown } | null;
  const raw = session?.lead_image;
  if (raw === undefined || raw === null) return null;
  const checked = validateLeadImage(raw, debateId);
  if (!checked.ok) {
    warn(`get-debate-lead-image: the lead_image record of debate ${debateId} is invalid (${checked.problem}); showing no image`);
    return null;
  }
  const found = await readLeadImage(debateId, checked.value, createDesktopLeadImageStore(debatesDir));
  if (found === null) {
    warn(`get-debate-lead-image: the stored copy ${checked.value.blob_key} of debate ${debateId} is missing; showing no image`);
    return null;
  }
  return { image: `data:${found.contentType};base64,${Buffer.from(found.bytes).toString('base64')}` };
}

export function registerDebateLeadImageHandler(): void {
  trustedHandle('get-debate-lead-image', (_event, debateId: unknown) => getDebateLeadImage(debateId, path.join(getDataRootPath(), 'debates')));
}
