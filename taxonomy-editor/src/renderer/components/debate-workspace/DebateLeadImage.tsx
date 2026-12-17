// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2276 (t/2243): fetches the stored lead image's bytes for a debate and shows the one figure. Alt, size and credit come from `debate.lead_image`;
// the bridge answers only the bytes (`{ image }`, a data URI) or null. No lead_image, no bytes, or a refused read: nothing is rendered.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { LeadImage } from '@lib/debate/leadImageCredit';
import { LeadImageFigure } from './LeadImageFigure';

/** t/2244: a published community debate carries `community_metadata`; its image bytes are read from the community route, not the signed-in user's own. */
export const leadImageSourceOf = (debate: object | null | undefined): 'community' | undefined => ((debate as { community_metadata?: unknown } | null | undefined)?.community_metadata ? 'community' : undefined);

export function DebateLeadImage({ debateId, leadImage, source }: { debateId: string; leadImage: LeadImage | null | undefined; source?: 'community' }) {
  // undefined = loading, null = nothing to show.
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  const hasImage = !!leadImage;
  const key = leadImage?.sha256 ?? '';
  useEffect(() => {
    let live = true;
    setSrc(undefined);
    if (!hasImage) return undefined;
    (source ? api.getDebateLeadImage(debateId, source) : api.getDebateLeadImage(debateId))
      .then(r => { if (live) setSrc(r?.image ?? null); })
      .catch((err: unknown) => {
        if (live) setSrc(null);
        const e = err as Error;
        getGlobalRecorder()?.record({ type: 'system.error', component: 'DebateLeadImage', level: 'warn', message: 'Lead image read refused or failed; showing none', error: { name: e?.name ?? 'Error', message: String(e?.message ?? err), stack: e?.stack } });
      });
    return () => { live = false; };
  }, [debateId, hasImage, key, source]);
  return <LeadImageFigure leadImage={leadImage} src={src} />;
}
