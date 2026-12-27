// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import React, { Suspense, lazy, useEffect } from 'react';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useDesktopOrWebAdmin } from '../../hooks/useDesktopOrWebAdmin';

import { SearchPanel } from '../edge-browser/SearchPanel';
import { RelatedEdgesPanel } from '../edge-browser/RelatedEdgesPanel';
import { AttributeFilterPanel } from '../analysis/AttributeFilterPanel';
import { AttributeInfoPanel } from '../analysis/AttributeInfoPanel';
import { LineagePanel } from '../analysis/LineagePanel';
import { PromptsPanel } from '../chat/PromptsPanel';
import { FallacyPanel } from '../analysis/FallacyPanel';
import { EdgeBrowser } from '../edge-browser/EdgeBrowser';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { POLICY_ALIGNMENT_SECTION_ID } from '../analysis/PolicyAlignmentSection';
import { PolicyDashboard } from '../analysis/PolicyDashboard';
import { VocabularyPanel } from './VocabularyPanel';
import { EntityBrowserPanel } from './EntityBrowserPanel';
import { CalibrationDashboard } from '../analysis/CalibrationDashboard';
import { BdiGroundingPanel } from '../analysis/BdiGroundingPanel';
import type { PromptCatalogEntry } from '../../data/promptCatalog';
import './ToolbarPaneRenderer.css';

/** t/1406 (PI D-44): Policy Alignment is now a section of the Policy Dashboard. An old link or saved state that still
 *  names the 'policyAlignment' panel lands on that section, and the redirect is logged so a stale caller can be found. */
function LegacyPolicyAlignmentRedirect() {
  useEffect(() => {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'toolbar-pane-renderer', level: 'warn',
      message: 'WARN: retired panel policyAlignment redirected to the Policy Dashboard Alignment section (t/1406)',
      error: { name: 'RetiredPanelRedirect', message: 'policyAlignment -> policyDashboard (alignment section)' },
    });
  }, []);
  return <PolicyDashboard section={POLICY_ALIGNMENT_SECTION_ID} />;
}

const TerminalPanel = lazy(() => import('./TerminalPanel').then(m => ({ default: m.TerminalPanel })));

const FULL_WIDTH_PANELS = new Set([
  'edges', 'console', 'policyAlignment', 'policyDashboard',
  'vocabulary', 'attrFilter', 'attrInfo', 'calibration', 'entities',
]);

export function isFullWidthPanel(panel: string | null, promptInspectorActive: boolean): boolean {
  if (!panel) return false;
  if (panel === 'prompts' && promptInspectorActive) return true;
  return FULL_WIDTH_PANELS.has(panel);
}

interface ToolbarPaneRendererProps {
  panel: string | null;
  onSelectResult?: (id: string | null) => void;
  onAnalyze?: (element: { label: string; description: string; category: string }) => void;
  onSelectLineageValue?: (value: string | null) => void;
  onSelectFallacy?: (key: string | null) => void;
  onSelectPrompt?: (entry: PromptCatalogEntry | null) => void;
  onInspectorToggle?: (active: boolean) => void;
}

export function ToolbarPaneRenderer({
  panel,
  onSelectResult,
  onAnalyze,
  onSelectLineageValue,
  onSelectFallacy,
  onSelectPrompt,
  onInspectorToggle,
}: ToolbarPaneRendererProps) {
  const adminFeatures = useDesktopOrWebAdmin();
  switch (panel) {
    case 'search': return <SearchPanel onSelectResult={onSelectResult} onAnalyze={onAnalyze} />;
    case 'related': return <RelatedEdgesPanel />;
    case 'attrFilter': return <AttributeFilterPanel />;
    case 'attrInfo': return <AttributeInfoPanel />;
    case 'lineage': return <LineagePanel onSelectValue={onSelectLineageValue} />;
    case 'prompts': return <PromptsPanel onSelectPrompt={onSelectPrompt ?? (() => {})} onInspectorToggle={onInspectorToggle} />;
    case 'fallacy': return <FallacyPanel onSelectFallacy={onSelectFallacy} />;
    case 'edges': return <EdgeBrowser />;
    case 'console': return adminFeatures
      ? <Suspense fallback={<div className="toolbar-pane-terminal-loading">Loading terminal...</div>}><TerminalPanel /></Suspense>
      : null;
    case 'policyAlignment': return <LegacyPolicyAlignmentRedirect />;
    case 'policyDashboard': return <PolicyDashboard />;
    case 'vocabulary': return <VocabularyPanel />;
    case 'entities': return <EntityBrowserPanel />;
    case 'calibration': return <CalibrationDashboard />;
    case 'bdiGrounding': return <BdiGroundingPanel />;
    default: return null;
  }
}

const TOOL_LABELS: Record<string, string> = {
  search: 'Search', related: 'Related Edges', attrFilter: 'Attribute Filter',
  attrInfo: 'Attribute Info', lineage: 'Intellectual Lineage', prompts: 'Prompts',
  fallacy: 'Possible Fallacies', edges: 'Edge Browser', console: 'Console',
  policyAlignment: 'Policy Alignment', policyDashboard: 'Policy Dashboard',
  vocabulary: 'Vocabulary', calibration: 'Calibration', entities: 'Entities',
  bdiGrounding: 'BDI Grounding',
};

export function PhoneToolClose() {
  const { toolbarPanel, setToolbarPanel } = useTaxonomyStore();
  if (!toolbarPanel) return null;
  return (
    <div className="phone-tool-close">
      <button onClick={() => setToolbarPanel(null)} className="phone-tool-close-btn">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="15 18 9 12 15 6" />
        </svg>
        {TOOL_LABELS[toolbarPanel] ?? toolbarPanel}
      </button>
    </div>
  );
}
