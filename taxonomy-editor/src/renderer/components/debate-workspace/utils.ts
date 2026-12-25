// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { TranscriptEntry, TaxonomyRef } from '../../types/debate';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { allNodesById } from '../../hooks/useTaxonomyStore/superseded';
import { speakerLabel } from './speakerHelpers';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { nodePovFromId } from '@lib/debate/nodeIdUtils';
import type { TabId } from '../../types/taxonomy';
import type { TopicContext } from '@lib/topic/browser';
import { campColorRef } from '../../topic/campColors';
import { keptPolicy } from '../../utils/policyRegistry';

// ── Speaker helpers ──────────────────────────────────────
// Defined in ./speakerHelpers (thin delegates to the shared resolveSpeaker, t/2256).
// Re-exported here so existing callers importing from './utils' are unaffected; the
// separate module keeps them out of reach of sibling test files that vi.mock('./utils').
// Use the direct `export ... from` form: an `import { speakerColor }` that is only
// re-exported (never called locally) gets elided under isolatedModules, which left
// utils.speakerColor undefined (t/2256). speakerLabel is imported above for local use.
export { speakerLabel, speakerColor } from './speakerHelpers';

// ── Policy action lookup ──────────────────────────────────

export function getPolicyAction(polId: string): string {
  const registry = useTaxonomyStore.getState().policyRegistry;
  if (!registry) return polId;
  const entry = keptPolicy(registry, polId);
  return entry ? entry.action : polId;
}

// ── Grounding helpers ────────────────────────────────────

export function groundingLabel(baseStrength: number | undefined): string {
  if (baseStrength === undefined) return '';
  if (baseStrength >= 0.65) return 'Grounded';
  if (baseStrength >= 0.35) return 'Reasoned';
  return 'Asserted';
}

export const GROUNDING_COLORS: Record<string, string | undefined> = {
  Grounded: '#22c55e',
  Asserted: '#f59e0b',
};

// ── Strength band helper ─────────────────────────────────

export const STRENGTH_BAND = (v: number) =>
  v >= 0.8 ? { label: 'Strong', color: '#22c55e' }
  : v >= 0.5 ? { label: 'Moderate', color: '#3b82f6' }
  : v >= 0.3 ? { label: 'Weak', color: '#f59e0b' }
  : { label: 'Very Weak', color: '#ef4444' };

// ── Percentage formatter ─────────────────────────────────

export function pctFmt(v: number): string { return `${(v * 100).toFixed(0)}%`; }

// ── Taxonomy cross-navigation helpers ────────────────────

/** Map node_id prefix to the taxonomy tab and CSS color */
export function nodeIdToTab(nodeId: string, topic?: TopicContext): { tab: TabId; colorVar: string } {
  const camp = topic?.campOfNodeId(nodeId);
  if (camp && camp !== 'situations') return { tab: camp.key as TabId, colorVar: campColorRef(camp.prefix) };
  const pov = nodePovFromId(nodeId);
  // Only a camp or situations has a colour token; any other kind of id (conflict-) stays muted.
  if (pov) return { tab: pov as TabId, colorVar: pov === 'conflicts' ? 'var(--text-muted)' : campColorRef(nodeId.split('-')[0]) };
  return { tab: 'situations', colorVar: 'var(--text-muted)' };
}

/** Resolve a node_id to its label from the taxonomy store */
export function getNodeLabel(nodeId: string): string {
  const state = useTaxonomyStore.getState();
  // t/4362: a transcript may cite a node now held out of state.<pov>.nodes as superseded. allNodesById looks up the exact stored
  // node across the full set of the topic's camps (superseded included), so a cited id still resolves to its as-cited label.
  const node = allNodesById(state).get(nodeId) ?? state.situations?.nodes?.find((n: { id: string }) => n.id === nodeId);
  return node ? node.label : nodeId;
}

export function getNodeWeight(nodeId: string): { category?: string; confidence?: number; priority?: number; operationality?: number } | null {
  const state = useTaxonomyStore.getState();
  const node = allNodesById(state).get(nodeId); // t/4362: exact stored node, superseded included
  if (!node) return null;
  return { category: node.category, confidence: node.confidence, priority: node.priority, operationality: node.operationality };
}

/** Navigate the main application window to a taxonomy node and focus it. */
export function focusMainWindowNode(nodeId: string): void {
  api.focusNodeInMainWindow(nodeId);
}

// ── Policy ref helpers ────────────────────────────────────

/** Combined taxonomy + policy refs entry type */
export type PolicyRefEntry = string | { policy_id: string; relevance: string };

export function resolvePolRef(ref: PolicyRefEntry): { id: string; relevance: string | null } {
  if (typeof ref === 'string') return { id: ref, relevance: null };
  return { id: ref.policy_id, relevance: ref.relevance };
}

// ── Explain prompt helpers ────────────────────────────────

/** 'the A, the B, and the C'. */
function debaterList(labels: readonly string[]): string {
  const names = labels.map(l => `the ${l}`);
  return names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

export function buildExplainPrompt(entry: TranscriptEntry, campLabels: readonly string[]): string {
  const speaker = speakerLabel(entry.speaker);
  const refs = entry.taxonomy_refs || [];
  let prompt = `Explain this section of a debate between ${debaterList(campLabels)}:\n\n`;
  prompt += `[${speaker} — ${entry.type}]\n${entry.content}\n`;
  if (refs.length > 0) {
    prompt += `\nTaxonomy references cited:\n`;
    for (const ref of refs) {
      const label = getNodeLabel(ref.node_id);
      prompt += `- ${ref.node_id} (${label}): ${ref.relevance}\n`;
    }
  }
  return prompt;
}

/** t/4514: the right-click "Explain…" prompt for a selection, scoped to that excerpt only
 *  (not the whole entry) — kept separate from buildExplainPrompt's whole-entry scoping. */
export function buildSelectionExplainPrompt(selectedText: string, campLabels: readonly string[]): string {
  return `Explain this excerpt from a debate between ${debaterList(campLabels)}:\n\n${selectedText}\n`;
}

/**
 * t/4645: the copy half of "Copy prompt & open Gemini" — the escape hatch secondary to the
 * inline in-app answer. Awaited and reported, so a caller can guarantee Gemini never opens on a
 * failed copy (a plain click must not silently jump the user to Gemini with nothing on their
 * clipboard) and can decide its own timing for opening Gemini relative to showing a confirmation.
 * Opening Gemini itself is the caller's job (`api.openExternal('https://gemini.google.com/app')`)
 * — deliberately not bundled here, since ExplainPanel opens it only after a visible confirmation
 * interstitial, while the right-click fallback (no persistent UI surface to show one on) opens
 * immediately on success.
 */
export async function copyPromptForGemini(prompt: string): Promise<boolean> {
  try {
    await api.clipboardWriteText(prompt);
    return true;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'debate-workspace',
      level: 'warn',
      message: 'Copy-prompt-for-Gemini clipboard write failed — not opening Gemini',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return false;
  }
}

// ── Markdown helpers ─────────────────────────────────────

/** Strip markdown headings the AI sometimes hallucinates at the top of a statement (e.g. "# Engine Thermometer Accelerator"). */
export function stripLeadingHeadings(text: string): string {
  return text.replace(/^(?:#{1,3}\s+.*\n*)+/, '').trimStart();
}

/** t/1794: a link whose label holds another link, `[A [B](u1) c](u2)`, which models write when they wrap an already linked citation again. Markdown cannot nest
 *  links, so the brackets and URLs printed as text. The inner link is kept (its label and URL are the specific ones) and the outer wrapper is dropped. */
const NESTED_LINK = /\[[^\[\]]*\[([^\[\]]*)\]\(([^()\s]*)\)[^\[\]]*\]\([^()\s]*\)/;
function flattenNestedLinks(text: string): string {
  let out = text;
  for (let i = 0; i < 5 && NESTED_LINK.test(out); i++) out = out.replace(new RegExp(NESTED_LINK, 'g'), '[$1]($2)');
  return out;
}

/** Fix markdown links broken by newlines inside `[text](url)` — AI models often wrap long URLs.
 *  Also repairs garbled DOI links: if the link text contains a (doi:...) parenthetical, extract
 *  the DOI and use it to reconstruct the correct URL, then clean up the display text. */
export function fixMarkdownLinks(text: string): string {
  return flattenNestedLinks(text).replace(/\[([^\]]*)\]\(\s*([\s\S]*?)\s*\)/g, (_match, linkText: string, url: string) => {
    let cleanUrl = url.replace(/\s+/g, '');
    let cleanText = linkText;

    // If the link text contains doi:..., extract the FIRST DOI and use it to fix the URL.
    // The AI often omits closing parens, so match flexibly: stop at whitespace, paren, or end.
    const doiMatch = linkText.match(/doi:\s*(10\.\d{4,9}\/\S+?)(?:\s|\)|$)/i);
    if (doiMatch) {
      cleanUrl = `https://doi.org/${doiMatch[1]}`;
      // Strip ALL doi parentheticals (with or without closing paren) and trailing junk
      cleanText = linkText
        .replace(/\s*\(?doi:[^)]*\)?/gi, '')
        .replace(/\s*\([A-Z]{1,5}\d{8,}\)/g, '')
        .replace(/\d+\)\]?$/, '')  // trailing "41)]" junk
        .trim();
    }

    return `[${cleanText || linkText}](${cleanUrl})`;
  });
}

/**
 * Rendered-text offset of a DOM point `(node, offset)` within `container` — the
 * length of the concatenated text-node content that precedes it. This lives in
 * the same rendered-text space CommentOverlay resolves against (its TreeWalker
 * concatenates text-node values), so a comment anchored with this offset round-
 * trips even when the selection spans inline markdown (**bold**, [links]) that
 * `selectedText.indexOf` on the raw markdown source would miss (t/1694).
 */
export function renderedOffsetOf(container: HTMLElement, node: Node, offset: number): number {
  const preRange = document.createRange();
  preRange.selectNodeContents(container);
  preRange.setEnd(node, offset);
  return preRange.toString().length;
}

// ── Tier metadata (shared across StatementCard + DebateWorkspace) ────────────

/** Tiers that render a structured analysis view (not prose text). Used to derive
 *  the active "mode" (Text vs Analysis) without a second store field. 'why' (t/4625) is
 *  deliberately NOT in this set — it gets its own render branch and its own mode, not the
 *  Plan/Claims/etc. sub-tier machinery this set otherwise drives. */
export const META_TIERS = new Set(['reasoning', 'claims']);

/** t/697: the Convergence view was removed (PI decision). Old saves and preferences can still carry
 *  the 'convergence' tier, so it stays readable but is never shown: it opens on Reasoning. Nothing on
 *  disk is rewritten. The fallback is logged once per session, not once per statement. */
let warnedRetiredTier = false;
export function shownTier<T extends string>(tier: T): Exclude<T, 'convergence'> | 'reasoning' {
  if (tier !== 'convergence') return tier as Exclude<T, 'convergence'>;
  if (!warnedRetiredTier) {
    warnedRetiredTier = true;
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'debate-workspace',
      level: 'warn',
      message: "Display tier 'convergence' is saved on a statement or as the default, but the Convergence view was removed (t/697); showing Reasoning instead",
    });
  }
  return 'reasoning';
}
/** Test hook: lets a test observe the once-per-session WARN again. */
export function resetRetiredTierWarning(): void { warnedRetiredTier = false; }

/** Why-mode tiers: 'why' is the BDI tab, 'terms' the Vocabulary tab. 'terms' moved here from
 *  How, keeping its id so a saved per-entry 'terms' override opens on Why → Vocabulary. */
export const WHY_TIERS = new Set(['why', 'terms', 'lineage']);

/** Human-readable labels for every tier — single source of truth for both
 *  per-statement controls and the global toolbar (consolidates the previously
 *  duplicated maps; labels updated: Med→Medium, Detail→Detailed per t/2172). */
export const TIER_LABELS: Record<string, string> = {
  brief: 'Brief', medium: 'Medium', detailed: 'Detailed', reasoning: 'Plan',
  claims: 'Claims', terms: 'Vocabulary', lineage: 'Lineage', why: 'BDI',
};

/** The three-way mode a display tier belongs to (t/4625: Text | Why | How — "How" is the
 *  label; the tier id stays `analysis`, a label-only rename). Checked ahead of META_TIERS so
 *  'why' classifies as its own mode rather than falling into the How/Analysis sub-tier set.
 *  Single source of truth for both StatementTierPills (per-statement) and GlobalModeControl. */
export type DisplayMode = 'text' | 'why' | 'analysis';
export function modeOfTier(tier: string): DisplayMode {
  if (WHY_TIERS.has(tier)) return 'why';
  return META_TIERS.has(tier) ? 'analysis' : 'text';
}

// ── Statement density (t/701, docs/ux/debate-statement-density.md) ──────────

/** §2: two lengths, not three. Medium is no longer offered: a stored or default `medium` shows as
 *  Brief. Every other tier passes through. Nothing on disk is rewritten. */
export function lengthTier<T extends string>(tier: T): Exclude<T, 'medium'> | 'brief' {
  return tier === 'medium' ? 'brief' : (tier as Exclude<T, 'medium'>);
}

/** §5: the plain-language kind shown after the speaker. An unknown type shows as itself. */
const KIND_LABELS: Record<string, string> = {
  opening: 'Opening statement', statement: 'Response', cross_respond: 'Response', question: 'Question',
  answer: 'Answer', intervention: 'Intervention', reflection: 'Reflection', system: 'Note',
  concluding: 'Synthesis', 'fact-check': 'Fact check', probing: 'Probing questions',
};
export function kindLabel(type: string): string { return KIND_LABELS[type] ?? type; }

/** §3: the word count behind "Read full statement (≈N words)", rounded to the nearest 10. */
export function roundedWordCount(content: string): number {
  const words = content.trim().split(/\s+/).filter(Boolean).length;
  return Math.round(words / 10) * 10;
}

/** §7 (as corrected in t/701#4): a stored `brief` summary in an old debate can end with a
 *  generated `Tagline: …` close. A Brief has no sign-off, so the caller shows `body` and drops
 *  the tagline. Returns the text before it and the tagline without its label, or `tagline: null`
 *  when there is none. Only a tagline at the very end counts. */
export function splitTagline(content: string): { body: string; tagline: string | null } {
  const m = /(?:^|\s)[*_]{0,2}Tagline:[*_]{0,2}[ \t]*([^\n]+?)\s*$/i.exec(content);
  if (!m) return { body: content, tagline: null };
  const tagline = m[1].replace(/^[*_]+|[*_]+$/g, '').trim();
  if (!tagline) return { body: content, tagline: null };
  return { body: content.slice(0, m.index).trimEnd(), tagline };
}

/** §8: the first sentence of a text, for a collapsed turn's claim row in an old debate. */
export function firstSentence(text: string): string {
  const flat = stripLeadingHeadings(text).replace(/\s+/g, ' ').trim();
  const m = /^.*?[.!?](?=\s|$)/.exec(flat);
  return m ? m[0] : flat;
}

/** t/1447 (PI): the lead of a text for a collapsed turn: whole sentences until there are at least `min` of them AND about
 *  `minWords` words, never more than `max`. A one-sentence text gives that sentence; 'Yes.' followed by more gives more than 'Yes.'. */
export function leadSentences(text: string, opts: { min: number; max: number; minWords: number }): string {
  const flat = stripLeadingHeadings(text).replace(/\s+/g, ' ').trim();
  const sentences = flat.match(/[^.!?]*[.!?]+(?=\s|$)|[^.!?]+$/g)?.map(x => x.trim()).filter(Boolean) ?? [];
  const out: string[] = [];
  let words = 0;
  for (const sentence of sentences) {
    out.push(sentence);
    words += sentence.split(' ').length;
    if (out.length >= opts.max || (out.length >= opts.min && words >= opts.minWords)) break;
  }
  return out.join(' ');
}

// ── Find-in-debate helpers ────────────────────────────────

export function countOccurrences(text: string, query: string): number {
  if (!query) return 0;
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  let count = 0, pos = 0;
  while ((pos = lower.indexOf(q, pos)) !== -1) { count++; pos += q.length; }
  return count;
}

// ── Adaptive phase types (shared by DebateActionBar + DebateWorkspace) ──

export type AdaptivePhase = 'confrontation' | 'argumentation' | 'concluding';

export const ADAPTIVE_PHASES: AdaptivePhase[] = ['confrontation', 'argumentation', 'concluding'];

export const ADAPTIVE_PHASE_LABELS: Record<AdaptivePhase, string> = {
  'confrontation': 'Confrontation',
  'argumentation': 'Argumentation',
  'concluding': 'Concluding',
};

export const ADAPTIVE_PHASE_COLORS: Record<AdaptivePhase, string> = {
  'confrontation': '#f59e0b',
  'argumentation': '#3b82f6',
  'concluding': '#10b981',
};
