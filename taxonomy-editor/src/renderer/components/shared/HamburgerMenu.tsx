// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useRef, useCallback, useEffect, Fragment } from 'react';
import { Layers, Shield, Users, X, type LucideIcon } from 'lucide-react';
import { usePreferencesStore } from '../../store/preferencesStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { isElectronMode } from '@bridge';
import { HelpDialog } from '../settings/HelpDialog';
import { SettingsDialog } from '../settings/SettingsDialog';
import { FeedbackPopover } from './FeedbackPopover';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useFlag } from '../../hooks/useFeatureFlags';
import { useNavVisibilityContext } from '../../hooks/useNavVisibilityContext';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import {
  NAV_ITEMS, getVisibleNavItems, getSecondaryByGroup,
  type NavItem, type NavAction, type NavGroup,
  hintFor,
} from '../../data/navConfig';
import type { TabId } from '../../types/taxonomy';
import { useToolActivation } from './useToolActivation';
import { useTopic } from '../../topic/TopicProvider';
import { isCampTab } from '../../navigation/campTabs';
import { TOOL_NAMES, clearToolMemory, type ToolId } from '../../navigation/toolMemory';
import './HamburgerMenu.css';
import { pageAddress } from '../../lib/siteAddress';
import { PRODUCT_NAME } from '@lib/electron-shared/productName';

/** t/1186: the Advanced / Simple switch as a row of the More sheet, with its one-line explanation (Design t/1186#2 item 6). */
function AdvancedSwitchRow({ advanced, onToggle }: { advanced: boolean; onToggle: () => void }) {
  return (
    <button
      className={`hamburger-item hamburger-advanced${advanced ? ' active' : ''}`}
      onClick={onToggle}
      aria-label={advanced ? 'Switch to Simple view' : 'Switch to Advanced view'}
    >
      <Layers size="1.25em" />
      <span>{advanced ? 'Simple' : 'Advanced'}</span>
      <span className="hamburger-item-hint">{advanced ? 'Back to the simple view' : 'Adds tools for researchers'}</span>
    </button>
  );
}

function AuthSection() {
  const auth = useAuthStatus();
  if (!auth || import.meta.env.VITE_TARGET !== 'web') return null;
  return (
    <>
      <div className="hamburger-divider" />
      {auth.anonymous ? (
        <>
          <a className="hamburger-item hamburger-link" href={pageAddress('/api/auth/fresh-login/github')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/></svg>
            <span>Sign in with GitHub</span>
          </a>
          <a className="hamburger-item hamburger-link" href={pageAddress('/api/auth/fresh-login/google')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M12 8v8" /><path d="M8 12h8" /></svg>
            <span>Sign in with Google</span>
          </a>
        </>
      ) : (
        <>
          <div className="hamburger-item hamburger-item-static">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
            <span>{auth.user}{auth.idp ? ` (${auth.idp})` : ''}</span>
          </div>
          <a className="hamburger-item hamburger-link" href={pageAddress('/api/auth/logout')}
            onClick={() => { clearToolMemory(); getGlobalRecorder()?.record({ type: 'auth.logout_initiated', component: 'auth', level: 'info', message: 'User initiated logout', data: { target: '/api/auth/logout', source: 'hamburger-menu' } }); }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></svg>
            <span>Sign out</span>
          </a>
        </>
      )}
    </>
  );
}

/** Hash-route nav button (Community Library, Admin Review) — extracted so adding a second one
 *  (t/3678) doesn't push HamburgerMenu's own branch count over the complexity ceiling. */
function HashNavButton({ hash, icon: Icon, label, act }: {
  hash: string;
  icon: LucideIcon;
  label: string;
  act: (action: () => void) => void;
}) {
  return (
    <button
      className={`hamburger-item${window.location.hash === hash ? ' active' : ''}`}
      onClick={() => act(() => { window.location.hash = hash; window.location.reload(); })}
    >
      <Icon size="1.25em" />
      <span>{label}</span>
    </button>
  );
}

/** The six tools of the primary tier: their rows follow the tool-memory rules (docs/ux/navigation-tool-memory.md section 5). */
const isToolId = (id: string): id is ToolId => id in TOOL_NAMES;

/**
 * t/1936: a tool row of the More sheet. A tap goes to the tool's last state and closes the sheet; a tool with a remembered instance shows its
 * title as a muted second line and a List button (44 px, aria-label "{Tool} list") that goes to the collection and closes the sheet.
 */
function MoreToolRow({ item, active, before, onDone }: { item: NavItem; active: boolean; before: () => void; onDone: () => void }) {
  const tool = item.id as ToolId;
  const activation = useToolActivation(tool, { before, after: onDone, activeClickGoesToList: false });
  const hint = hintFor(item.hint, useTopic().camps.length);
  return (
    <div className="hamburger-tool-row">
      <button
        className={`hamburger-item${active ? ' active' : ''}`}
        title={activation.tip}
        {...activation.props}
      >
        <item.icon size="1.25em" />
        <span>{item.label}</span>
        {activation.instanceTitle ? <span className="hamburger-item-instance">{activation.instanceTitle}</span> : hint && <span className="hamburger-item-hint">{hint}</span>}
      </button>
      {activation.instanceTitle !== null && (
        <button type="button" className="hamburger-list-btn" aria-label={`${TOOL_NAMES[tool]} list`} onClick={activation.goToList}>List</button>
      )}
      {activation.extras}
    </div>
  );
}

interface HamburgerMenuProps {
  isOpen: boolean;
  onClose: () => void;
}

type ToolbarPanel = 'search' | 'related' | 'attrFilter' | 'attrInfo' | 'lineage' | 'prompts' | 'console' | 'fallacy' | 'edges' | 'policyAlignment' | 'policyDashboard' | 'vocabulary' | 'calibration';

const GROUP_LABELS: Record<NavGroup, string> = { browse: 'Browse', analysis: 'Analysis', tools: 'Tools' };

export function HamburgerMenu({ isOpen, onClose }: HamburgerMenuProps) {
  const topic = useTopic();
  const {
    toolbarPanel, setToolbarPanel,
    activeTab, setActiveTab,
    selectedNodeId,
    clearSimilarSearch,
    showRelatedEdges,
    attributeFilter, runAttributeFilter,
    clearAttributeFilter,
    attributeInfo, showAttributeInfo,
    clearAttributeInfo,
    loadAll, loading,
  } = useTaxonomyStore();
  const breakpoint = useBreakpoint();
  const adminFeatures = useFlag('permission-admin-features');
  const communityFlag = useFlag('env-web-community-library');
  // t/1186: Simple view shows the main entries only; the support tools (Other Tools) appear in Advanced view, as on the rail.
  const advanced = usePreferencesStore((s) => s.viewMode) === 'advanced';
  const setViewMode = usePreferencesStore((s) => s.setViewMode);
  const [showHelp, setShowHelp] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);

  const drawerRef = useRef<HTMLDivElement>(null);
  const touchRef = useRef({ startX: 0, currentX: 0, swiping: false });

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [isOpen, onClose]);

  const clearCurrentPanel = useCallback(() => {
    if (toolbarPanel === 'search') clearSimilarSearch();
    else if (toolbarPanel === 'related') showRelatedEdges(null);
    else if (toolbarPanel === 'attrFilter') clearAttributeFilter();
    else if (toolbarPanel === 'attrInfo') clearAttributeInfo();
  }, [toolbarPanel, clearSimilarSearch, showRelatedEdges, clearAttributeFilter, clearAttributeInfo]);

  const switchTab = useCallback((tab: TabId) => {
    clearCurrentPanel();
    useTaxonomyStore.setState({ relatedNodeId: null, selectedEdge: null });
    setToolbarPanel(null);
    setActiveTab(tab);
  }, [clearCurrentPanel, setToolbarPanel, setActiveTab]);

  const toggle = useCallback((panel: ToolbarPanel) => {
    if (toolbarPanel === panel) {
      clearCurrentPanel();
      setToolbarPanel(null);
    } else {
      if (panel === 'related' && selectedNodeId) {
        showRelatedEdges(selectedNodeId);
      } else if (panel === 'attrFilter' && !attributeFilter) {
        runAttributeFilter('epistemic_type', 'empirical_claim');
      } else if (panel === 'attrInfo' && !attributeInfo) {
        showAttributeInfo('epistemic_type', 'empirical_claim');
      } else {
        setToolbarPanel(panel);
      }
    }
  }, [toolbarPanel, clearCurrentPanel, setToolbarPanel, selectedNodeId, showRelatedEdges, attributeFilter, runAttributeFilter, attributeInfo, showAttributeInfo]);

  const act = useCallback((action: () => void) => {
    action();
    onClose();
  }, [onClose]);

  // Swipe-left to dismiss
  const onTouchStart = (e: React.TouchEvent) => {
    touchRef.current = { startX: e.touches[0].clientX, currentX: e.touches[0].clientX, swiping: true };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (!touchRef.current.swiping) return;
    touchRef.current.currentX = e.touches[0].clientX;
    const delta = touchRef.current.currentX - touchRef.current.startX;
    if (delta < 0 && drawerRef.current) {
      drawerRef.current.style.transform = `translateX(${delta}px)`;
    }
  };
  const onTouchEnd = () => {
    if (!touchRef.current.swiping) return;
    const delta = touchRef.current.currentX - touchRef.current.startX;
    touchRef.current.swiping = false;
    if (drawerRef.current) drawerRef.current.style.transform = '';
    if (delta < -80) onClose();
  };

  const isPovTab = isCampTab(topic, activeTab);
  const isPhone = breakpoint === 'phone' || breakpoint === 'phone-lg';
  const isDebateContext = activeTab === 'debate' || activeTab === 'chat';

  // Items the rail already shows (the former bottom nav set) — exclude from this menu
  const bottomNavIds = new Set<string>(['search']);
  if (isDebateContext) {
    bottomNavIds.add('debate');
    bottomNavIds.add('chat');
  } else {
    bottomNavIds.add('taxonomy');
    if (!isPhone) bottomNavIds.add('debate');
  }

  // NavConfig-driven items
  const navCtx = useNavVisibilityContext(); // whole flag record — no subset to drift (t/2641)
  const visibleItems = getVisibleNavItems(NAV_ITEMS, navCtx);
  const primaryNavItems = visibleItems.filter(i => i.tier === 'primary' && !bottomNavIds.has(i.id));
  const secondaryGroups = getSecondaryByGroup(visibleItems);
  // t/1186 (Design #3): on a phone Help is an icon in the mobile header bar (MobileHelpButton), not a row in this sheet.
  const systemNavItems = visibleItems.filter(i => i.tier === 'system' && i.id !== 'help');

  const isNavItemActive = (item: NavItem): boolean => {
    if (item.action.type === 'switchTab') return activeTab === item.action.target && toolbarPanel === null;
    if (item.action.type === 'togglePanel') return toolbarPanel === item.action.target;
    if (item.action.type === 'custom' && item.id === 'taxonomy') return isPovTab && toolbarPanel === null;
    return false;
  };

  const dispatchNav = (action: NavAction) => {
    if (action.type === 'switchTab') {
      switchTab(action.target as TabId);
    } else if (action.type === 'togglePanel') {
      toggle(action.target as ToolbarPanel);
    } else if (action.type === 'custom') {
      // 'taxonomy' is a tool id: renderNavItem routes it to MoreToolRow (activateTool), so dispatchNav never sees it (t/1970 S1).
      if (action.id === 'feedback') {
        setShowFeedback(true);
      } else if (action.id === 'help') {
        setShowHelp(true);
      } else if (action.id === 'reload') {
        if (!loading) void loadAll(true);
      } else if (action.id === 'settings') {
        setShowSettings(true);
      }
    }
  };

  const showAdminReview = isElectronMode() || adminFeatures;

  // What ran before a tab switch: close the open panel and clear the related selection. The navigation itself is activateTool.
  const beforeTool = () => {
    clearCurrentPanel();
    useTaxonomyStore.setState({ relatedNodeId: null, selectedEdge: null });
    setToolbarPanel(null);
  };

  const renderNavItem = (item: NavItem) => isToolId(item.id) ? (
    <MoreToolRow key={item.id} item={item} active={isNavItemActive(item)} before={beforeTool} onDone={onClose} />
  ) : (
    <button
      key={item.id}
      className={`hamburger-item${isNavItemActive(item) ? ' active' : ''}`}
      onClick={() => act(() => dispatchNav(item.action))}
    >
      <item.icon size="1.25em" />
      <span>{item.label}</span>
      {item.hint && <span className="hamburger-item-hint">{hintFor(item.hint, topic.camps.length)}</span>}
    </button>
  );

  return (
    <>
      <div
        className={`hamburger-backdrop${isOpen ? ' open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={drawerRef}
        className={`hamburger-drawer${isOpen ? ' open' : ''}`}
        role="dialog"
        aria-label="Navigation menu"
        aria-modal="true"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        <div className="hamburger-header">
          <button className="hamburger-close" onClick={onClose} aria-label="Close menu">
            <X size="1.25em" />
          </button>
          <span className="hamburger-title">{PRODUCT_NAME}</span>
        </div>

        <div className="hamburger-body">
          {primaryNavItems.length > 0 && (
            <>
              {primaryNavItems.map(renderNavItem)}
              <div className="hamburger-divider" />
            </>
          )}

          <AdvancedSwitchRow advanced={advanced} onToggle={() => void setViewMode(advanced ? 'simple' : 'advanced')} />

          {advanced && secondaryGroups.map((group, gi) => (
            <Fragment key={group.group}>
              {gi > 0 && <div className="hamburger-divider" />}
              {isPhone && <div className="hamburger-section">{GROUP_LABELS[group.group]}</div>}
              {group.items.map(renderNavItem)}
            </Fragment>
          ))}

          <div className="hamburger-divider" />

          {communityFlag && <HashNavButton hash="#community" icon={Users} label="Community Library" act={act} />}
          {showAdminReview && <HashNavButton hash="#admin" icon={Shield} label="Admin Review" act={act} />}

          <div className="hamburger-divider" />
          {systemNavItems.map(item => (
            <button
              key={item.id}
              className="hamburger-item"
              onClick={() => { dispatchNav(item.action); onClose(); }}
            >
              <item.icon size="1.25em" />
              <span>{item.label}</span>
            </button>
          ))}

          <AuthSection />
        </div>
      </div>

      {showHelp && <HelpDialog onClose={() => setShowHelp(false)} />}
      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}
      {showFeedback && (
        <div className="dialog-overlay" onClick={() => setShowFeedback(false)}>
          <div onClick={e => e.stopPropagation()}>
            <FeedbackPopover onClose={() => setShowFeedback(false)} />
          </div>
        </div>
      )}
    </>
  );
}
