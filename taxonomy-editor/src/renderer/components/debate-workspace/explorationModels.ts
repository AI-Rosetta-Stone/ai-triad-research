// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2105: the exploration-model list of the Debate options popover. It used to pick "cheap" models by matching
// /flash|haiku|llama/i against "<label> (<backend>)" (so every model of the "ollama" backend matched through its name). The
// registry already says which model is the fast/cheap one of each backend: ai-models.json `debateTiers.basic` (backend -> id).
// The list is those models, one per backend, in registry order. TL ruling t/2105#2.

import { flatModelOptions, type FlatModelOption } from '../shared/ModelPickerFlat';

type RegistryModels = Readonly<Record<string, ReadonlyArray<{ value: string; label: string }>>>;

/** The registry's basic-tier model ids: the values of `debateTiers.basic` (one per backend). */
export function basicTierModelIds(registry: { debateTiers?: { basic?: Readonly<Record<string, string>> } }): ReadonlySet<string> {
  return new Set(Object.values(registry.debateTiers?.basic ?? {}).filter((id): id is string => typeof id === 'string' && id !== ''));
}

/**
 * The exploration-model options: the basic-tier models in registry order, labelled "<label> (<backend>)". When none of them is
 * in the picker lists the first three models are offered, as before. A SAVED model that is not in the list stays selectable and
 * shown (its registry label when it has one, else its id): a stored choice is never silently switched.
 */
export function explorationModelOptions(
  modelsByBackend: RegistryModels,
  registry: { debateTiers?: { basic?: Readonly<Record<string, string>> } },
  saved: string | null,
): FlatModelOption[] {
  const basic = basicTierModelIds(registry);
  const picked = flatModelOptions(modelsByBackend, m => basic.has(m.value));
  const options = picked.length > 0 ? picked : flatModelOptions(modelsByBackend).slice(0, 3);
  if (!saved || options.some(o => o.value === saved)) return options;
  const known = flatModelOptions(modelsByBackend, m => m.value === saved)[0];
  return [...options, known ?? { value: saved, label: saved, backend: '' }];
}
