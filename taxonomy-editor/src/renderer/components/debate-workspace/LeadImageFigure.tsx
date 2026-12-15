// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2276 (t/2243): the lead image of a debate, one figure for the Report, the Brief and the Transcript (Design's spec, t/2276#1).
// Presentational: it gets the stored `lead_image` and the bytes' address; DebateLeadImage.tsx fetches the bytes. The credit is the lib's
// `leadImageCredit` text with its labelled parts as anchors, never as HTML. If the image fails to load the whole figure collapses.

import { useState, type ReactNode } from 'react';
import { leadImageCredit, type LeadImage } from '@lib/debate/leadImageCredit';
import './LeadImageFigure.css';

type CreditLink = { label: string; url: string };

/** `text` with each link's label (a substring of it, in order) as an anchor. A label not found is skipped, so the text is never lost. */
export function creditParts(text: string, links: readonly CreditLink[]): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  links.forEach((l, i) => {
    const idx = text.indexOf(l.label, at);
    if (idx < 0) return;
    if (idx > at) out.push(text.slice(at, idx));
    out.push(<a key={i} href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a>);
    at = idx + l.label.length;
  });
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export function LeadImageFigure({ leadImage, src }: { leadImage: LeadImage | null | undefined; src: string | null | undefined }) {
  const [failed, setFailed] = useState(false);
  if (!leadImage || !src || failed) return null;
  const credit = leadImageCredit(leadImage);
  return (
    <figure className="lead-image" data-testid="debate-lead-image">
      <div className="lead-image-frame" style={{ aspectRatio: `${leadImage.width} / ${leadImage.height}` }}>
        <img className="lead-image-img" src={src} alt={leadImage.alt} width={leadImage.width} height={leadImage.height} onError={() => setFailed(true)} />
      </div>
      <figcaption className="lead-image-credit">{creditParts(credit.text, credit.links)}</figcaption>
    </figure>
  );
}
