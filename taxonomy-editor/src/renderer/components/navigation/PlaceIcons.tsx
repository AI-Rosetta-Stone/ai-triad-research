// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804 (docs/ux/debate-round2-breadcrumb-outline.md §2): the pieces of the two trailing icons that are not the share popover. An icon that cannot act is
// shown disabled with its reason: aria-disabled (so it stays focusable), aria-describedby on a one-line reason, the reason as its tooltip, and an info toast
// on activation because a tooltip is unreadable by touch.

import { useEffect, useId, useState, type ComponentType } from 'react';
import { Check, ExternalLink, Share2 } from 'lucide-react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { PlaceInfo } from '../../navigation/types';
import { postNavNotice } from '../../navigation/navNotice';
import { openPlaceInNewWindow } from '../../navigation/openInWindow';
import type { WindowAction } from '../../navigation/placeActions';
import type { PlacePublisher } from '../../navigation/shareProvider';
import { useCopyWithFeedback } from '../../hooks/useCopyWithFeedback';
import './PlaceIcons.css';
import { OpenWindowIcon, openElsewhereName } from '../shared/OpenWindowIcon';
import { absolutePageAddress } from '../../lib/siteAddress';

type IconComponent = ComponentType<{ 'aria-hidden'?: boolean | 'true' | 'false'; className?: string }>;

export function DisabledPlaceIcon({ Icon, name, reason, className }: { Icon: IconComponent; name: string; reason: string; className: string }) {
  const reasonId = useId();
  return (
    <>
      <button
        type="button"
        className={`nav-locbar-btn nav-locbar-place-icon ${className}`}
        aria-disabled="true"
        aria-label={name}
        aria-describedby={reasonId}
        title={reason}
        onClick={() => postNavNotice(reason)}
      >
        <Icon aria-hidden="true" />
      </button>
      <span id={reasonId} className="sr-only">{reason}</span>
    </>
  );
}

export const DisabledShareIcon = ({ reason }: { reason: string }) => <DisabledPlaceIcon Icon={Share2} name="Share" reason={reason} className="nav-locbar-share" />;

/** Share for a place that has no provider but an address worth copying (a library, Home, a community debate): copies `origin + path`. */
export function AddressShareButton({ place, label }: { place: PlaceInfo; label: string }) {
  const { copied, failed, copy } = useCopyWithFeedback();
  const url = absolutePageAddress(place.path);
  useEffect(() => { if (copied) postNavNotice('Link copied'); }, [copied]);
  return (
    <>
      <button type="button" className="nav-locbar-btn nav-locbar-place-icon nav-locbar-share" aria-label={label} title={failed ? 'Copy failed — use the field below' : label} onClick={() => void copy(url)}>
        {copied ? <Check aria-hidden="true" /> : <Share2 aria-hidden="true" />}
      </button>
      {failed && (
        <span className="nav-locbar-share-fallback">
          <input type="text" readOnly value={url} aria-label="Page address" onFocus={e => e.currentTarget.select()} />
          <button type="button" className="btn-xs btn-ghost" onClick={() => void copy(url)}>Copy this link</button>
        </span>
      )}
    </>
  );
}

/** Share on a place a step of its own publishes (a debate's Share with Community): runs the step, then toasts what happened. */
export function PublishShareButton({ publisher }: { publisher: PlacePublisher }) {
  const [sharing, setSharing] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const run = async () => {
    if (sharing) return;
    // Once this page has submitted or published the debate, another click must not do it again: it says so (the place itself only turns public on reload).
    if (done) { postNavNotice(`Already ${done.charAt(0).toLowerCase()}${done.slice(1)}`); return; }
    setSharing(true);
    try {
      const outcome = await publisher.publish();
      if (outcome === null) return; // t/3055: cancelled
      setDone(outcome);
      postNavNotice(outcome);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'location-bar', level: 'warn', message: 'Share icon: publishing failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      postNavNotice(`Could not share: ${(err as Error).message}`);
    } finally {
      setSharing(false);
    }
  };
  return (
    <button type="button" className="nav-locbar-btn nav-locbar-place-icon nav-locbar-share" aria-label={publisher.label} aria-busy={sharing} title={sharing ? 'Sharing…' : 'Submit this debate for community review'} onClick={() => void run()}>
      <Share2 aria-hidden="true" />
    </button>
  );
}

/** Open in new window: the item place's own target, the current address in a new tab (web), or a disabled icon with the reason. Hidden under 640 px. */
export function NewWindowIcon({ place, action, desktop }: { place: PlaceInfo; action: WindowAction; desktop: boolean }) {
  if (action.kind === 'hidden') return null;
  const name = openElsewhereName(desktop);
  if (action.kind === 'disabled') return <DisabledPlaceIcon Icon={ExternalLink} name={name} reason={action.reason} className="nav-locbar-newwin" />;
  const open = () => {
    if (action.kind === 'item') openPlaceInNewWindow(action.place);
    else window.open(absolutePageAddress(place.path), '_blank', 'noopener');
  };
  return (
    <button type="button" className="nav-locbar-btn nav-locbar-place-icon nav-locbar-newwin" onClick={open} aria-label={name} title={name}>
      <OpenWindowIcon iconOnly />
    </button>
  );
}
