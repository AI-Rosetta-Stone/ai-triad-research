// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useRef, type MouseEvent, type CSSProperties } from 'react';
import { ChevronRight } from 'lucide-react';
import { NAV_ITEMS } from '../../data/navConfig';
import type { Crumb, PlaceTool } from '../../navigation/types';
import { CollapsedCrumbsMenu } from './CollapsedCrumbsMenu';
import { roles, useBreadcrumbFit, type FitPlan } from './breadcrumbFit';
import './LocationBar.css';

interface LocationBarProps {
  crumbs: Crumb[];
  tool: PlaceTool;
  /** A plain click on an up-link: navigate in place to `href` (a push). */
  onUp: (href: string) => void;
  /** How many leading crumbs are the place's own; the rest are a pane's sub-crumbs (t/1767). Default: all of them. */
  subStart?: number;
}

const isWeb = import.meta.env.VITE_TARGET === 'web';

function CrumbText({ crumb }: { crumb: Crumb }) {
  return (
    <>
      {crumb.camp && <span className={`nav-locbar-dot nav-locbar-dot-${crumb.camp}`} aria-hidden="true" />}
      {crumb.text}
    </>
  );
}

/**
 * The breadcrumb half of the location bar (docs/ux/navigation-location-bar.md § Breadcrumb,
 * § Clickable breadcrumb). The tool's rail icon leads; the last crumb is the current place,
 * plain text with `aria-current="location"`. An ancestor is a link only when it leads UP to a
 * different place (`crumb.href`); other ancestors are plain text.
 */
const crumbId = (crumb: Crumb, index: number) => `${crumb.key ?? index}\u0001${crumb.text}`;

/** The cap (px, separator taken off) a plan puts on one crumb's content, as a CSS variable; none leaves the crumb at its natural width. */
function capStyle(max: number | null): CSSProperties | undefined {
  return max === null ? undefined : ({ '--crumb-max': `${Math.max(0, max - 24)}px` } as CSSProperties);
}

function capFor(plan: FitPlan, index: number, title: number, group: number): number | null {
  if (index === title) return plan.titleMax;
  return index === group ? plan.groupMax : null;
}

interface AncestorCrumbProps { crumb: Crumb; id: string; cap: number | null; yields: boolean; onUp: (href: string) => void }

/** A crumb before the current one: a sub-crumb button, an up link, or plain text; with its separator. */
function AncestorCrumb({ crumb, id, cap, yields, onUp }: AncestorCrumbProps) {
  const handleUpClick = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    // Web: Ctrl/⌘/Shift-click keep the browser's default (a new tab or window). Electron has no
    // window type for a collection, so every click there navigates in place.
    if (isWeb && (e.ctrlKey || e.metaKey || e.shiftKey)) return;
    e.preventDefault();
    onUp(href);
  };
  return (
    // eslint-disable-next-line local/no-inline-style -- the fit plan's cap is a measured width, passed as a CSS variable
    <li data-crumb={id} className={`nav-locbar-crumb${cap !== null ? ' nav-locbar-capped' : ''}${yields ? ' nav-locbar-yields' : ''}`} style={capStyle(cap)}>
      {crumb.onSelect ? (
        <button type="button" className="nav-locbar-link nav-locbar-subcrumb" title={crumb.text} onClick={crumb.onSelect}>
          <CrumbText crumb={crumb} />
        </button>
      ) : crumb.href ? (
        <a href={crumb.href} className="nav-locbar-link" title={`Up to ${crumb.text}`} onClick={e => handleUpClick(e, crumb.href!)}>
          <CrumbText crumb={crumb} />
        </a>
      ) : (
        <span className="nav-locbar-text" title={crumb.title ?? crumb.text} aria-label={crumb.title}><CrumbText crumb={crumb} /></span>
      )}
      <ChevronRight className="nav-locbar-separator" aria-hidden="true" />
    </li>
  );
}

export function LocationBar({ crumbs, tool, onUp, subStart }: LocationBarProps) {
  const navRef = useRef<HTMLElement>(null);
  const start = subStart ?? crumbs.length;
  const hasSub = start < crumbs.length;
  const plan = useBreadcrumbFit(navRef, crumbs.map(crumbId), hasSub ? start : crumbs.length);
  const { title, group, firstCollapsible, lastCollapsible } = roles(crumbs.length, hasSub ? start : crumbs.length);
  // The `…` menu stands for the view and group crumbs, and for the title as well once the plan folds it (t/1791); with no view or group, for the title alone.
  const foldStart = plan.titleFolded ? title : firstCollapsible;
  const foldEnd = lastCollapsible >= 0 ? lastCollapsible : title;
  const ToolIcon = NAV_ITEMS.find(item => item.id === tool)?.icon;

  return (
    <nav ref={navRef} className="nav-locbar-crumbs" aria-label="Breadcrumb">
      {ToolIcon && <ToolIcon className="nav-locbar-tool-icon" aria-hidden="true" />}
      <ol className={hasSub ? 'nav-locbar-has-sub' : undefined}>
        {crumbs.map((crumb, index) => {
          const isCurrent = index === crumbs.length - 1;
          const folded = plan.collapsed && foldStart >= 0 && index >= foldStart && index <= foldEnd;
          if (folded && index === foldStart) {
            return <CollapsedCrumbsMenu key="collapsed" crumbs={crumbs.slice(foldStart, foldEnd + 1)} />;
          }
          if (folded) return null;
          const cap = capFor(plan, index, title, group);
          if (isCurrent) {
            return (
              <li key={crumb.key ?? index} data-crumb={crumbId(crumb, index)} className="nav-locbar-crumb nav-locbar-current" aria-current="location" title={crumb.title ?? crumb.text} aria-label={crumb.title}>
                <CrumbText crumb={crumb} />
              </li>
            );
          }
          return <AncestorCrumb key={crumb.key ?? index} crumb={crumb} id={crumbId(crumb, index)} cap={cap} yields={index === title || index === group} onUp={onUp} />;
        })}
      </ol>
    </nav>
  );
}
