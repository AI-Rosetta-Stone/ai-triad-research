// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { Ellipsis } from 'lucide-react';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { NAV_ITEMS, getVisibleNavItems } from '../../data/navConfig';
import { useNavVisibilityContext } from '../../hooks/useNavVisibilityContext';
import { useToolActivation } from './useToolActivation';
import { useTopic } from '../../topic/TopicProvider';
import { isCampTab, firstCampTab } from '../../navigation/campTabs';
import type { ToolId } from '../../navigation/toolMemory';
import './BottomNav.css';

/**
 * One tool of the bottom nav. t/1936: a tap on an inactive tool goes to its last state; a tap on the ACTIVE tool goes to its collection
 * (the touch equivalent of the rail's double-click), the same rules as the rail and the More menu (docs/ux/navigation-tool-memory.md section 5).
 */
function BottomNavTool({ tool, label, active, before, icon }: { tool: ToolId; label: string; active: boolean; before: () => void; icon: React.ReactNode }) {
  const activation = useToolActivation(tool, { before, activeClickGoesToList: true });
  return (
    <>
      <button
        className={`bottom-nav-item${active ? ' active' : ''}`}
        title={activation.tip}
        {...activation.props}
      >
        {icon}
        <span className="bottom-nav-label">{label}</span>
      </button>
      {activation.extras}
    </>
  );
}

interface BottomNavProps {
  onOpenMore?: () => void;
}

export function BottomNav({ onOpenMore }: BottomNavProps) {
  const topic = useTopic();
  const debateOffered = getVisibleNavItems(NAV_ITEMS, useNavVisibilityContext()).some(i => i.id === 'debate'); // t/2587: a reading-only topic has no Debate entry
  const breakpoint = useBreakpoint();
  const {
    activeTab,
    toolbarPanel, setToolbarPanel,
    clearSimilarSearch,
  } = useTaxonomyStore();

  const navIcon = (id: string, size = 22) => {
    const Icon = NAV_ITEMS.find(i => i.id === id)?.icon;
    return Icon ? <Icon size={size} /> : null;
  };

  if (breakpoint === 'desktop' || breakpoint === 'tablet-lg') return null;

  const tab = activeTab as string;
  const isDebateContext = tab === 'debate' || tab === 'chat';
  const isPhone = breakpoint === 'phone' || breakpoint === 'phone-lg';
  const isPovTab = isCampTab(topic, tab);

  const handleSearch = () => {
    if (toolbarPanel === 'search') {
      clearSimilarSearch();
      setToolbarPanel(null);
    } else {
      setToolbarPanel('search');
    }
  };

  // What ran before a tab switch: close the open panel and clear the related selection. The navigation itself is activateTool.
  const beforeTool = () => {
    useTaxonomyStore.setState({ relatedNodeId: null, selectedEdge: null });
    setToolbarPanel(null);
  };

  return (
    <>
      <nav className="bottom-nav" role="navigation" aria-label="Bottom navigation">
        {isDebateContext ? (
          // t/1186: Debate before Chat, matching the primary order (Design t/1186#3: Debate, Ask, Taxonomy, Chat, Op-Ed, Search).
          <>
            <BottomNavTool tool="debate" label="Debate" active={activeTab === 'debate'} before={beforeTool} icon={navIcon('debate')} />
            <BottomNavTool tool="chat" label="Chat" active={activeTab === 'chat'} before={beforeTool} icon={navIcon('chat')} />
          </>
        ) : (
          <>
            {!isPhone && debateOffered && (
              <BottomNavTool tool="debate" label="Debate" active={activeTab === 'debate'} before={beforeTool} icon={navIcon('debate')} />
            )}
            <BottomNavTool tool="taxonomy" label="Taxonomy" active={isPovTab && toolbarPanel === null} before={beforeTool} icon={navIcon('taxonomy')} />
          </>
        )}

        <button
          className={`bottom-nav-item${toolbarPanel === 'search' ? ' active' : ''}`}
          onClick={handleSearch}
        >
          {navIcon('search')}
          <span className="bottom-nav-label">Search</span>
        </button>

        <button
          className="bottom-nav-item"
          onClick={onOpenMore}
        >
          <Ellipsis size="1.5em" />
          <span className="bottom-nav-label">More</span>
        </button>
      </nav>
    </>
  );
}
