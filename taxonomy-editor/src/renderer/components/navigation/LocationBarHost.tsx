// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useRef, useEffect } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useChatStore } from '../../hooks/useChatStore';
import { useOpEdStore } from '../../hooks/useOpEdStore';
import { useInquiryStore } from '../../hooks/useInquiryStore';
import { placeOf } from '../../navigation/placeOf';
import { navHistory } from '../../navigation';
import { useShownSubCrumbs, useShownTitleSelect } from '../../navigation/subCrumbs';
import { scrollPaneToTop, withTitleSelect, withTopActions } from '../../navigation/crumbActions';
import { goToPath } from '../../navigation/restore';
import { useTopic } from '../../topic/TopicProvider';
import type { TopicContext } from '@lib/topic/browser';
import type { Crumb } from '../../navigation/types';
import { subscribeToolActivation } from '../../navigation/toolMemory';
import { isElectronMode } from '@bridge';
import { windowActionFor } from '../../navigation/placeActions';
import { NewWindowIcon } from './PlaceIcons';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { LocationBar } from './LocationBar';
import { TopicChip } from '../topicSwitcher/TopicChip';
import { LocationBarShareButton } from './LocationBarShareButton';
import { MobileHelpButton } from '../shared/MobileHelpButton';
import { backAction, historyButtonName, type BackAction } from './backAction';
import '../../navigation/povShareProvider'; // t/4786: side-effect registration for the ⧉ share button
import '../../navigation/debatePublisher'; // t/1804: a debate's Share with Community, behind the same icon
import './LocationBarHost.css';

const isElectron = import.meta.env.VITE_TARGET !== 'web';
const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

/** The op-ed camp crumb of each camp the topic declares, by prefix. */
function campCrumbs(topic: TopicContext): Record<string, Crumb> {
  // Crumb['camp'] is still the three-prefix union (type-level, t/1970 S1: it leaves with the types in phase 3), hence the cast.
  return Object.fromEntries(topic.camps.map(c => [c.prefix, { text: c.label, camp: c.prefix as Crumb['camp'] }]));
}

/** t/1186: no left rail at these widths (the bottom bar and the More sheet stand in), so Help sits in the header bar. */
function hasNoRail(breakpoint: string | undefined): boolean {
  return breakpoint === 'phone' || breakpoint === 'phone-lg' || breakpoint === 'tablet';
}

/**
 * ← — plain Back, or "Up to {ancestor}" under the phone up rule (see backAction). The shortcut
 * belongs to Back only, so the up form carries no shortcut hint.
 */
function BackButton({ action, onBack, onUp }: { action: BackAction; onBack: () => void; onUp: (href: string) => void }) {
  const isUp = action.kind === 'up';
  const disabled = !isUp && !action.enabled;
  return (
    <button
      type="button"
      className="nav-locbar-btn"
      onClick={() => (isUp ? onUp(action.href) : onBack())}
      disabled={disabled}
      aria-disabled={disabled}
      aria-label={action.name}
      aria-keyshortcuts={isUp ? undefined : (isMac ? 'Meta+BracketLeft' : 'Alt+ArrowLeft')}
      title={isUp ? action.name : `${action.name} (${isMac ? '⌘[' : 'Alt+←'})`}
    >
      <ArrowLeft aria-hidden="true" />
    </button>
  );
}

/**
 * The location bar (t/4640; docs/ux/navigation-location-bar.md): ← (→ in Electron) ▾ and the
 * breadcrumb, as the first row of the main content column. Store hooks live here, not in
 * MainApp, so a store change re-renders the bar and not the app shell.
 */
export function LocationBarHost() {
  const topic = useTopic();
  const [, setHistoryVersion] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const announceNext = useRef(false);
  const announceText = useRef<string | null>(null);

  const taxonomyState = useTaxonomyStore();
  const debateState = useDebateStore();
  const chatState = useChatStore();
  const opEdState = useOpEdStore();
  const inquiryState = useInquiryStore();
  const place = placeOf(topic, {
    taxonomyStore: taxonomyState,
    debateStore: debateState,
    chatStore: chatState,
    opEdStore: opEdState,
    inquiryStore: inquiryState,
    activeTab: taxonomyState.activeTab,
  });

  // Re-render on every history change (buttons, the op-ed camp crumb), and announce the
  // new place after a Back / Forward / up navigation or a tool activation (§ Announcements).
  useEffect(() => navHistory.subscribe((entry) => {
    setHistoryVersion(v => v + 1);
    if (announceNext.current) {
      announceNext.current = false;
      setAnnouncement(announceText.current ?? entry.label);
      announceText.current = null;
    }
  }), []);
  // t/1936: a tool activated from the rail, the bottom nav or the More menu is announced too: the instance's label, or "{Tool} list" for a collection.
  useEffect(() => subscribeToolActivation((text) => {
    announceNext.current = true;
    announceText.current = text;
  }), []);

  const breakpoint = useBreakpoint();
  const isPhone = breakpoint === 'phone';
  const helpInBar = hasNoRail(breakpoint);
  const entries = navHistory.entries();
  const index = navHistory.index();
  const canGoBack = navHistory.canGoBack();
  const canGoForward = isElectron && navHistory.canGoForward();

  // The op-ed camp is a view of the set (?pov=), not part of the store — read it off the entry.
  const titleSelect = useShownTitleSelect(place.placeKey, isPhone);
  const crumbs = withTitleSelect(withTopActions([...place.crumbs], place, () => scrollPaneToTop()), titleSelect);
  if (place.tool === 'opeds' && place.placeKey !== 'opeds:none') {
    const pov = new URLSearchParams(navHistory.current()?.path.split('?')[1] ?? '').get('pov');
    const campCrumb = pov ? campCrumbs(topic)[pov] : undefined;
    if (campCrumb) crumbs.push({ ...campCrumb, onSelect: () => scrollPaneToTop() });
  }

  // t/1767: the pane's sub-crumbs follow the place's own crumbs; display only (`back` and `windowAction` are computed from `crumbs` / `place`).
  const subCrumbs = useShownSubCrumbs(place.placeKey, isPhone);
  const shownCrumbs = subCrumbs.length > 0 ? [...crumbs, ...subCrumbs] : crumbs;

  const navigate = (action: () => void) => {
    announceNext.current = true;
    action();
  };

  const back = backAction({ isPhone, canGoBack, backDest: entries[index - 1], crumbs });
  const forwardName = historyButtonName('Forward', canGoForward ? entries[index + 1] : undefined);

  const windowAction = windowActionFor(place, { desktop: isElectronMode(), isPhone });

  return (
    <div className="nav-locbar location-bar-host">
      <div className="nav-locbar-history" role="group" aria-label="History">
        <BackButton
          action={back}
          onBack={() => navigate(() => navHistory.back())}
          onUp={href => navigate(() => goToPath(topic, href))}
        />
        {isElectron && (
          <button
            type="button"
            className="nav-locbar-btn"
            onClick={() => navigate(() => navHistory.forward())}
            disabled={!canGoForward}
            aria-disabled={!canGoForward}
            aria-label={forwardName}
            aria-keyshortcuts={isMac ? 'Meta+BracketRight' : 'Alt+ArrowRight'}
            title={`${forwardName} (${isMac ? '⌘]' : 'Alt+→'})`}
          >
            <ArrowRight aria-hidden="true" />
          </button>
        )}
      </div>

      <LocationBar crumbs={shownCrumbs} subStart={crumbs.length} tool={place.tool} onUp={href => navigate(() => goToPath(topic, href))} />

      {helpInBar && <MobileHelpButton />}
      <span className="nav-locbar-trailing">
        {isElectronMode() && <TopicChip fallbackName={topic.name} />}
        <LocationBarShareButton place={place} />
        <NewWindowIcon place={place} action={windowAction} desktop={isElectron} />
      </span>

      <div className="nav-locbar-live" aria-live="polite">{announcement}</div>
    </div>
  );
}
