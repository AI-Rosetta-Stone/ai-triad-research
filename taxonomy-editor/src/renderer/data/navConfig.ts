// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { countWord } from '../utils/countWord';
import { createLucideIcon, type LucideIcon } from 'lucide-react';
import {
  Search, LayoutGrid, MessageSquare, MessageCircle,
  Crosshair, TriangleAlert, CirclePlus, BookText,
  CircleCheck, GitFork, Link, BarChart3, ShieldAlert,
  BookOpen, LineChart, Terminal, FileText, CircleHelp, Star,
  RefreshCw, Settings, Building2, Boxes, Newspaper, Sparkles,
} from 'lucide-react';

// t/4543: the Rosetta Stone tool's rail icon — option A ("rosette") from the three choices
// presented in the approved t/4542 mockup (Rail.dc.html), picked because it's distinct from
// every other rail icon and reads as "a key to decode by," the Rosetta Stone's own metaphor.
export const RosetteIcon: LucideIcon = createLucideIcon('Rosette', [
  ['path', { d: 'M12 2l2.5 5.5L20 9l-4.5 4L17 19l-5-3-5 3 1.5-6L4 9l5.5-1.5z', key: 'rosette' }],
]);

export type NavAction =
  | { type: 'switchTab'; target: string }
  | { type: 'togglePanel'; target: string }
  | { type: 'custom'; id: string };

export type NavTier = 'primary' | 'secondary' | 'system';
export type NavGroup = 'browse' | 'analysis' | 'tools';

export interface NavItem {
  id: string;
  label: string;
  /** t/1186: one-line purpose, shown as a tooltip on hover and keyboard focus and set as aria-description. Primary items only. */
  hint?: string;
  icon: LucideIcon;
  tier: NavTier;
  group?: NavGroup;
  action: NavAction;
  // `flag`: single required flag. `anyFlag`: OR-of-flags — the item shows when ANY listed
  // flag is truthy (per-build reveal, e.g. Op-Eds shows in whichever build delivers its own
  // build flag). `advancedOnly`: shown only in the Advanced view (t/1283). `adminOnly`: admin-gated. Multiple keys AND together (t/2633).
  gate?: { flag?: string; anyFlag?: string[]; adminOnly?: boolean; advancedOnly?: boolean };
}

export const NAV_ITEMS: readonly NavItem[] = [
  // ── Primary tier ── t/1283 (PI directive 2026-12-05, supersedes t/1186#3): Rosetta Stone, Debate, Ask a Question
  // Chat, Op-Ed Studies, Taxonomy, Ask a Question (Advanced view only, t/1414), Search. Each carries a one-line purpose `hint` (tooltip on hover and keyboard focus,
  // and the button's aria-description). Draft wording from Design; final wording is Documentation's and the TL's.
  // t/4543: Rosetta Stone topmost, ungated (PI decision, t/4541#1). Search is not drawn on the rail (t/2813).
  { id: 'rosetta-stone', label: 'Rosetta Stone', hint: 'Start here: what this is, with an example', icon: RosetteIcon, tier: 'primary', action: { type: 'switchTab', target: 'rosetta-stone' } },
  { id: 'debate', label: 'Debate', hint: 'Understand a question: three perspectives argue it', icon: MessageSquare, tier: 'primary', action: { type: 'switchTab', target: 'debate' } },
  { id: 'chat', label: 'Chat', hint: 'Talk a question through with one perspective', icon: MessageCircle, tier: 'primary', action: { type: 'switchTab', target: 'chat' } },
  { id: 'opeds', label: 'Op-Ed Studies', hint: 'Read and draft op-eds from a debate', icon: Newspaper, tier: 'primary', action: { type: 'switchTab', target: 'opeds' }, gate: { anyFlag: ['env-electron-opeds', 'env-web-opeds'] } },
  { id: 'taxonomy', label: 'Taxonomy', hint: 'Browse what each perspective believes, wants and intends', icon: LayoutGrid, tier: 'primary', action: { type: 'custom', id: 'taxonomy' } },
  { id: 'inquiry', label: 'Ask a Question', hint: 'Type your own question', icon: Sparkles, tier: 'primary', action: { type: 'switchTab', target: 'inquiry' }, gate: { advancedOnly: true } },
  { id: 'search', label: 'Search', hint: 'Find an item or claim', icon: Search, tier: 'primary', action: { type: 'togglePanel', target: 'search' } },

  // ── Secondary tier — browse group ──
  { id: 'situations', label: 'Situations', icon: Crosshair, tier: 'secondary', group: 'browse', action: { type: 'switchTab', target: 'situations' } },
  { id: 'conflicts', label: 'Conflicts', icon: TriangleAlert, tier: 'secondary', group: 'browse', action: { type: 'switchTab', target: 'conflicts' } },
  { id: 'cruxes', label: 'Cruxes', icon: CirclePlus, tier: 'secondary', group: 'browse', action: { type: 'switchTab', target: 'cruxes' } },
  { id: 'summaries', label: 'Summaries', icon: BookText, tier: 'secondary', group: 'browse', action: { type: 'switchTab', target: 'summaries' }, gate: { flag: 'env-electron-summaries' } },
  { id: 'validation', label: 'Validation', icon: CircleCheck, tier: 'secondary', group: 'browse', action: { type: 'switchTab', target: 'validation' } },
  { id: 'entities', label: 'Entities', icon: Boxes, tier: 'secondary', group: 'browse', action: { type: 'togglePanel', target: 'entities' } },

  // ── Secondary tier — analysis group ──
  { id: 'lineage', label: 'Intellectual Lineage', icon: GitFork, tier: 'secondary', group: 'analysis', action: { type: 'togglePanel', target: 'lineage' } },
  { id: 'edges', label: 'Edge Browser', icon: Link, tier: 'secondary', group: 'analysis', action: { type: 'togglePanel', target: 'edges' } },
  { id: 'policyDashboard', label: 'Policy Dashboard', icon: BarChart3, tier: 'secondary', group: 'analysis', action: { type: 'togglePanel', target: 'policyDashboard' } },
  { id: 'fallacy', label: 'Possible Fallacies', icon: ShieldAlert, tier: 'secondary', group: 'analysis', action: { type: 'togglePanel', target: 'fallacy' } },
  { id: 'vocabulary', label: 'Vocabulary', icon: BookOpen, tier: 'secondary', group: 'analysis', action: { type: 'togglePanel', target: 'vocabulary' } },
  { id: 'calibration', label: 'Calibration', icon: LineChart, tier: 'secondary', group: 'analysis', action: { type: 'togglePanel', target: 'calibration' } },

  // ── Secondary tier — tools group ──
  { id: 'organizations', label: 'Organizations', icon: Building2, tier: 'secondary', group: 'tools', action: { type: 'switchTab', target: 'organizations' } },
  { id: 'console', label: 'Console', icon: Terminal, tier: 'secondary', group: 'tools', action: { type: 'togglePanel', target: 'console' }, gate: { adminOnly: true } },
  { id: 'prompts', label: 'Prompts', icon: FileText, tier: 'secondary', group: 'tools', action: { type: 'togglePanel', target: 'prompts' } },

  // ── System tier ──
  { id: 'feedback', label: 'Feedback', icon: Star, tier: 'system', action: { type: 'custom', id: 'feedback' } },
  { id: 'help', label: 'Help', icon: CircleHelp, tier: 'system', action: { type: 'custom', id: 'help' } },
  { id: 'reload', label: 'Reload', icon: RefreshCw, tier: 'system', action: { type: 'custom', id: 'reload' } },
  { id: 'settings', label: 'Settings', icon: Settings, tier: 'system', action: { type: 'custom', id: 'settings' } },
];

/**
 * Every feature flag referenced by any NAV_ITEMS gate (`flag` + `anyFlag`), deduped.
 * Derived from NAV_ITEMS so a newly-added gate flag is covered automatically. The nav
 * visibility context MUST thread all of these: `getVisibleNavItems` treats an absent
 * flag as falsy, so a gate flag missing from `navCtx.flags` silently hides its item even
 * with the flag ON — the class of bug that bit twice (t/2599, t/2633). Threading the
 * whole flag record (see `useNavVisibilityContext`) makes that drift impossible; this
 * export exists so a regression test can assert every gate flag is actually threaded.
 */
export const NAV_GATE_FLAGS: readonly string[] = Array.from(
  new Set(
    NAV_ITEMS.flatMap(item => {
      const g = item.gate;
      if (!g) return [];
      const flags: string[] = [];
      if (g.flag) flags.push(g.flag);
      if (g.anyFlag) flags.push(...g.anyFlag);
      return flags;
    }),
  ),
);

export interface NavVisibilityContext {
  flags: Record<string, boolean>;
  isAdmin: boolean;
  /** t/1283: the view mode; an `advancedOnly` item is hidden unless this is 'advanced'. */
  viewMode?: 'simple' | 'advanced';
  /** t/2587: the current topic's offered tools, or 'all'. Undefined keeps the legacy all-tools behavior. */
  offeredTools?: 'all' | readonly string[];
}

/** t/2587 (Design, t/2588): what a topic offers READING always shows: the Rosetta Stone home, the Taxonomy and Search. Every other entry that is not a system action (Help, Settings and the like) shows only when the topic's `tools` names its id: the Debate, Chat and Op-Eds rail entries and the whole Advanced drawer follow one rule. */
const READING_IDS = new Set(['rosetta-stone', 'taxonomy', 'search']);
const isHiddenByTopicTools = (item: NavItem, offered: 'all' | readonly string[] | undefined): boolean =>
  offered !== undefined && offered !== 'all' && item.tier !== 'system' && !READING_IDS.has(item.id) && !offered.includes(item.id);

/** t/1283 (PI D-20): the view-mode half of the gate, shared by the rail, the More sheet and Help so no surface keeps its own copy of the rule. */
export function isShownInView(item: NavItem, viewMode: 'simple' | 'advanced' | undefined): boolean {
  return !item.gate?.advancedOnly || viewMode === 'advanced';
}

export function getVisibleNavItems(
  items: readonly NavItem[],
  ctx: NavVisibilityContext,
): NavItem[] {
  return items.filter(item => {
    if (isHiddenByTopicTools(item, ctx.offeredTools)) return false;
    if (!item.gate) return true;
    if (item.gate.adminOnly && !ctx.isAdmin) return false;
    if (!isShownInView(item, ctx.viewMode)) return false;
    if (item.gate.flag && !ctx.flags[item.gate.flag]) return false;
    // OR-of-flags: hide unless at least one listed flag is truthy (t/2633).
    if (item.gate.anyFlag && !item.gate.anyFlag.some(f => ctx.flags[f])) return false;
    return true;
  });
}

export function getItemsByTier(items: readonly NavItem[], tier: NavTier): NavItem[] {
  return items.filter(i => i.tier === tier);
}

export function getSecondaryByGroup(items: readonly NavItem[]): { group: NavGroup; items: NavItem[] }[] {
  const secondary = items.filter(i => i.tier === 'secondary');
  const groups: NavGroup[] = ['browse', 'analysis', 'tools'];
  return groups
    .map(g => ({ group: g, items: secondary.filter(i => i.group === g) }))
    .filter(g => g.items.length > 0);
}

/** A rail hint for the open topic: the debate's says how many perspectives argue (t/3348). */
export const hintFor = (hint: string | undefined, camps: number): string | undefined => hint?.replace('three perspectives', `${countWord(camps)} perspectives`);
