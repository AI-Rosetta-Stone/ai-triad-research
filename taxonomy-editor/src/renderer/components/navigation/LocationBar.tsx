// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { pageAddress } from '../../lib/siteAddress'; // t/2713: the link's address carries the page's own topic prefix; onUp still gets the unprefixed path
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

/** One crumb's content: a button (onSelect), a link (href) or plain text. The current crumb is the same, so it can be clicked too (t/1851); its `li` carries aria-current. */
function CrumbAction({ crumb, current, onUp }: { crumb: Crumb; current?: boolean; onUp: (e: MouseEvent<HTMLAnchorElement>, href: string) => void }) {
  if (crumb.onSelect) {
    return (
      <button type="button" className="nav-locbar-link nav-locbar-subcrumb" title={crumb.text} onClick={crumb.onSelect}>
        <CrumbText crumb={crumb} />
      </button>
    );
  }
  if (crumb.href) {
    const href = crumb.href;
    return (
      <a href={pageAddress(href)} className="nav-locbar-link" title={current ? crumb.text : `Up to ${crumb.text}`} onClick={e => onUp(e, href)}>
        <CrumbText crumb={crumb} />
      </a>
    );
  }
  return <span className="nav-locbar-text" title={crumb.title ?? crumb.text} aria-label={crumb.title}><CrumbText crumb={crumb} /></span>;
}

/**
 * The breadcrumb half of the location bar (docs/ux/navigation-location-bar.md § Breadcrumb,
 * § Clickable breadcrumb). The tool's rail icon leads; the last crumb is the current place
 * (its `li` carries `aria-current="location"`). Every crumb with an action is clickable, the current one included: a button for
 * `crumb.onSelect`, a link for `crumb.href`; a crumb with neither is plain text.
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

/** Web: Ctrl/⌘/Shift-click keep the browser's default (a new tab or window). Electron has no window type for a collection, so every click there navigates in place. */
function upClick(onUp: (href: string) => void) {
  return (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (isWeb && (e.ctrlKey || e.metaKey || e.shiftKey)) return;
    e.preventDefault();
    onUp(href);
  };
}

/** A crumb before the current one: a sub-crumb button, an up link, or plain text; with its separator. */
function AncestorCrumb({ crumb, id, cap, yields, onUp }: AncestorCrumbProps) {
  return (
    // eslint-disable-next-line local/no-inline-style -- the fit plan's cap is a measured width, passed as a CSS variable
    <li data-crumb={id} className={`nav-locbar-crumb${cap !== null ? ' nav-locbar-capped' : ''}${yields ? ' nav-locbar-yields' : ''}`} style={capStyle(cap)}>
      <CrumbAction crumb={crumb} onUp={upClick(onUp)} />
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
            return <CollapsedCrumbsMenu key="collapsed" crumbs={crumbs.slice(foldStart, foldEnd + 1)} onUp={onUp} />;
          }
          if (folded) return null;
          const cap = capFor(plan, index, title, group);
          if (isCurrent) {
            return (
              <li key={crumb.key ?? index} data-crumb={crumbId(crumb, index)} className="nav-locbar-crumb nav-locbar-current" aria-current="location" title={crumb.title ?? crumb.text} aria-label={crumb.title}>
                <CrumbAction crumb={crumb} current onUp={upClick(onUp)} />
              </li>
            );
          }
          return <AncestorCrumb key={crumb.key ?? index} crumb={crumb} id={crumbId(crumb, index)} cap={cap} yields={index === title || index === group} onUp={onUp} />;
        })}
      </ol>
    </nav>
  );
}
