// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * KIND registry — sole tool-vocabulary site for UsageHierarchy (spec §4, t/2561).
 * Adding a new tool = adding one row here + emitting view.dwell with subject_id.
 * No component changes required.
 *
 * t/3352: the camp vocabulary (which node-id prefixes are camp nodes, and what to call them)
 * is topic-owned. inferKind/labelForId take an optional CampVocabulary and default to the
 * built-in AI topic's table, so an AI-topic tree classifies exactly as before; a caller with
 * a topic bound passes campVocabularyOf(topic).
 */

import { isBuiltinTopic } from '@lib/debate/seatInfo';
import type { TopicContext } from '@lib/topic/browser';

/** A topic's camp vocabulary: the node-id prefixes that are camp nodes, and each prefix's display label. */
export interface CampVocabulary {
  prefixes: ReadonlySet<string>;
  labels: Record<string, string>;
}

export interface KindDef {
  /** Short tag shown on the row. */
  tag: string;
  /** Column header when this kind appears as a child row. Derived from actual child kind, not parent. */
  columnHeader: string;
  /** Count-metric unit in the summary card (e.g. "Nodes"). Empty = metric hidden. */
  countUnit: string;
  /** Show a monospaced ID chip next to the label. */
  showIdChip: boolean;
}

export const KIND_REGISTRY: Record<string, KindDef> = {
  root:         { tag: 'All usage',           columnHeader: 'Section',        countUnit: 'Items',          showIdChip: false },
  section:      { tag: 'App section',          columnHeader: '',               countUnit: '',               showIdChip: false },
  camp:         { tag: 'POV camp',             columnHeader: 'Camp',           countUnit: '',               showIdChip: false },
  category:     { tag: 'BDI category',         columnHeader: 'Category',       countUnit: '',               showIdChip: false },
  node:         { tag: 'Taxonomy node',        columnHeader: 'Node',           countUnit: 'Nodes',          showIdChip: true  },
  conversation: { tag: 'Chat conversation',    columnHeader: 'Conversation',   countUnit: 'Conversations',  showIdChip: false },
  chain:        { tag: 'Lineage chain',        columnHeader: 'Lineage chain',  countUnit: '',               showIdChip: false },
  source:       { tag: 'Lineage source',       columnHeader: 'Source',         countUnit: 'Sources',        showIdChip: true  },
  situation:    { tag: 'Situation',            columnHeader: 'Situation',      countUnit: '',               showIdChip: false },
  perspective:  { tag: 'Camp perspective',     columnHeader: 'Perspective',    countUnit: 'Perspectives',   showIdChip: false },
};

/** Returns the KindDef for kind, falling back to root so unknown kinds always render. */
export function getKind(kind: string): KindDef {
  return KIND_REGISTRY[kind] ?? KIND_REGISTRY['root'];
}

const SECTION_IDS = new Set(['taxonomy', 'chat', 'lineage', 'situations', 'debate-engine', 'summaries']);
const CAMP_IDS    = new Set(['acc', 'saf', 'skp', 'cc']);
const CAT_SUFFIXES = new Set(['bel', 'des', 'int']);

const CAMP_LABELS: Record<string, string> = {
  acc: 'Accelerationist',
  saf: 'Safetyist',
  skp: 'Skeptic',
  cc:  'Cross-Cutting',
};

/** The built-in AI topic's camp vocabulary — the default for callers with no topic bound (t/3352). */
export const BUILTIN_CAMP_VOCAB: CampVocabulary = { prefixes: CAMP_IDS, labels: CAMP_LABELS };

/**
 * Infer the KIND of a tree node from its ID, per the instrumentation spec (§2.1 of
 * usage-analytics-instrumentation.md). Used by UsageHierarchy to label rows without
 * requiring each node to carry an explicit type field. `camps` defaults to the built-in
 * AI topic's vocabulary; pass campVocabularyOf(topic) for another topic's tree (t/3352).
 */
export function inferKind(id: string, camps: CampVocabulary = BUILTIN_CAMP_VOCAB): string {
  if (id === 'root') return 'root';
  if (SECTION_IDS.has(id)) return 'section';
  if (camps.prefixes.has(id)) return 'camp';
  if (id.startsWith('src-')) return 'source';
  if (id.startsWith('sit-')) return 'situation';
  if (id.startsWith('conv-') || id.startsWith('chat-')) return 'conversation';
  if (id.startsWith('chain-') || id.startsWith('lin-')) return 'chain';
  return kindOfIdParts(id.split('-'), camps) ?? 'root';
}

/** Category/node classification for hyphen-split IDs, extracted from inferKind to keep its complexity budget (t/3352). */
function kindOfIdParts(parts: string[], camps: CampVocabulary): string | null {
  if (parts.length === 2 && camps.prefixes.has(parts[0]) && CAT_SUFFIXES.has(parts[1])) return 'category';
  if (parts.length >= 3 && camps.prefixes.has(parts[0])) return 'node';
  return null;
}

/**
 * The camp vocabulary of a topic (t/3352): its camps' node-id prefixes and display labels.
 * The built-in AI topic's data carries 'cc' (cross-cutting) node ids although its manifest
 * declares three camps (acc/saf/skp), so for that topic the vocabulary is BUILTIN_CAMP_VOCAB —
 * the table the hardcoded code used before t/3352 — and AI-topic trees classify exactly as
 * before (Quality review, p/46#49). Any other topic classifies only its own declared camps.
 */
export function campVocabularyOf(topic: TopicContext): CampVocabulary {
  if (isBuiltinTopic(topic)) return BUILTIN_CAMP_VOCAB;
  return {
    prefixes: new Set(topic.camps.map(c => c.prefix)),
    labels: Object.fromEntries(topic.camps.map(c => [c.prefix, c.label])),
  };
}

const SECTION_LABELS: Record<string, string> = {
  taxonomy:      'Taxonomy',
  chat:          'Chat',
  lineage:       'Intellectual Lineage',
  situations:    'Situations',
  'debate-engine': 'Debate Engine',
  summaries:     'Summaries',
};

const CAT_LABELS: Record<string, string> = {
  bel: 'Beliefs',
  des: 'Desires',
  int: 'Intentions',
};

/** Human-readable display label for a node ID. `camps` defaults to the built-in AI topic's vocabulary (t/3352). */
export function labelForId(id: string, camps: CampVocabulary = BUILTIN_CAMP_VOCAB): string {
  if (SECTION_LABELS[id]) return SECTION_LABELS[id];
  if (camps.labels[id]) return camps.labels[id];
  const parts = id.split('-');
  if (parts.length === 2 && CAT_LABELS[parts[1]]) return CAT_LABELS[parts[1]];
  return id;
}
