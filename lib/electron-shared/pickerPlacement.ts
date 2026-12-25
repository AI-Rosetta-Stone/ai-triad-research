// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3374: the menu shows only models with a `picker` entry, so an accepted model without one is invisible.

import { getGlobalRecorder } from '../flight-recorder/index.js';
import type { ModelEntry } from '../ai-client/registry.js';

/** Every menu model must declare a timeout floor (t/3555). Nothing is known about a new one, so it gets the patient
 *  floor the flagships use: a too-long wait costs less than a slow model failing as if the service were down. */
export const NEW_MODEL_MIN_TIMEOUT_MS = 300_000;

interface PickerConfig { models: ModelEntry[]; backends?: readonly { id: string }[]; defaults?: Readonly<Record<string, string>> }

/**
 * Orders for `count` new entries of one provider: above (lower than) every entry it has, except that they never take
 * first place from the provider's default, which switching family picks (t/3374#2, t/3375). Then they go right below it.
 */
function ordersFor(menu: readonly ModelEntry[], defaultId: string | undefined, count: number): number[] {
  const slots = [...Array(count).keys()];
  if (menu.length === 0) return slots.map((i) => i + 1);
  const first = Math.min(...menu.map((m) => m.picker!.order));
  if (!menu.some((m) => m.id === defaultId && m.picker!.order === first)) return slots.map((i) => first - count + i);
  const below = menu.map((m) => m.picker!.order).filter((order) => order > first);
  const next = below.length > 0 ? Math.min(...below) : first + count + 1;
  return slots.map((i) => first + ((next - first) * (i + 1)) / (count + 1));
}

/**
 * Give each just-added model a `picker` entry in place (the provider's name as its label, ordered by
 * {@link ordersFor}) and a timeout floor if it declares none. Returns the ids the menu still can't show, because
 * their provider is not listed in `backends`, and WARNs about them.
 */
export function placeInPicker(config: PickerConfig, addedIds: readonly string[]): string[] {
  const added = new Set(addedIds);
  const fresh = config.models.filter((m) => added.has(m.id) && !m.picker);
  for (const backend of new Set(fresh.map((m) => m.backend))) {
    const menu = config.models.filter((m) => m.backend === backend && m.picker);
    const group = fresh.filter((m) => m.backend === backend);
    const orders = ordersFor(menu, config.defaults?.[backend], group.length);
    group.forEach((m, i) => {
      m.picker = { label: m.label, order: orders[i] };
      m.minTimeoutMs ??= NEW_MODEL_MIN_TIMEOUT_MS;
    });
  }
  const listed = new Set((config.backends ?? []).map((b) => b.id));
  const hidden = fresh.filter((m) => !listed.has(m.backend)).map((m) => m.id);
  if (hidden.length > 0) {
    const message = hiddenModelsNote(hidden);
    console.warn(`[ModelDiscovery] ${message}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'model-discovery-refresh', level: 'warn', message, data: { hidden: hidden.length } });
  }
  return hidden;
}

export const hiddenModelsNote = (ids: readonly string[]): string =>
  `added but the menu can't show ${ids.join(', ')}: ai-models.json \`backends\` does not list the provider`;
