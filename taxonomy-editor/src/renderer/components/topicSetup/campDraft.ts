// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 step 3: the camps as the screen holds them, and how they are read from a proposal and sent to Set-TopicCamp.

/** The palette Set-TopicCamp draws from, in slot order (colour and symbol come from it, never from the camp). */
export const CAMP_SLOTS = [
  { slot: 'orange', symbol: '◆', name: 'Orange diamond' },
  { slot: 'blue', symbol: '▲', name: 'Blue triangle' },
  { slot: 'purple', symbol: '●', name: 'Purple circle' },
  { slot: 'rose', symbol: '■', name: 'Rose square' },
  { slot: 'olive', symbol: '★', name: 'Olive star' },
] as const;

export const ROLE_TAGS: Record<string, string> = { for: 'Argues for', against: 'Argues against', skeptic: 'Sees both sides', other: 'Another view' };

export interface KeyText { title: string }

export interface CampCardValue {
  key: string;
  prefix: string;
  label: string;
  role: string;
  description: string;
  /** Kinds of people, one per line while being typed. */
  voices: string;
  keyTexts: KeyText[];
  slot: string;
}

export interface CampDraft {
  camps: CampCardValue[];
  policyActions?: boolean;
  factCheck?: boolean;
}

export interface Contrast { subtopic: string; views: { campKey: string; paragraph: string }[] }

interface Proposed { key?: string; prefix?: string; label?: string; role?: string; description?: string; proponents?: string[]; keyTexts?: KeyText[]; slot?: string }

const toCard = (c: Proposed, i: number): CampCardValue => ({
  key: c.key ?? '', prefix: c.prefix ?? '', label: c.label ?? '', role: c.role ?? 'other', description: c.description ?? '',
  voices: (c.proponents ?? []).join('\n'), keyTexts: (c.keyTexts ?? []).map(t => ({ ...t })), slot: c.slot ?? CAMP_SLOTS[i % CAMP_SLOTS.length]!.slot,
});

export const cardsFrom = (camps: unknown): CampCardValue[] => (Array.isArray(camps) ? camps.map((c, i) => toCard(c as Proposed, i)) : []);

const lines = (text: string) => text.split('\n').map(l => l.trim()).filter(Boolean);

/** What Set-TopicCamp takes for one camp. An empty key text is left out. */
export const toSaved = (c: CampCardValue) => ({
  key: c.key, prefix: c.prefix, label: c.label.trim(), role: c.role, description: c.description.trim(), slot: c.slot,
  proponents: lines(c.voices), keyTexts: c.keyTexts.filter(t => t.title.trim()).map(t => ({ ...t, title: t.title.trim() })), // an author, year or address written elsewhere is kept
});

/** Why the camps cannot be approved yet, or null. */
export function campsBlocker(draft: CampDraft): string | null {
  if (draft.camps.length < 2) return 'Suggest the perspectives first.';
  if (draft.camps.some(c => !c.label.trim() || !c.description.trim())) return 'Every perspective needs a name and a description.';
  if (new Set(draft.camps.map(c => c.label.trim().toLowerCase())).size < draft.camps.length) return 'Two perspectives share a name.';
  if (draft.policyActions === undefined || draft.factCheck === undefined) return 'Answer the two questions.';
  return null;
}
