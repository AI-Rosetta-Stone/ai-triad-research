// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3889: the model list without one model, or without the registry's Ollama entries. A live list left with nothing reads as empty.

import type { AvailableModelsResult } from '../../hooks/useAvailableModels';

/** An installed model's id is `ollama:…`; the registry's own entries (`ollama-…`) may not be on the server. */
export const INSTALLED_PREFIX = 'ollama:';

export function narrowModels(avail: AvailableModelsResult, excluded: string | undefined, installedOnly: boolean): AvailableModelsResult {
  const live = installedOnly && avail.status !== 'idle';
  const models = avail.models.filter((m) => m.value !== excluded && (!live || m.value.startsWith(INSTALLED_PREFIX)));
  if (models.length === avail.models.length) return avail;
  return { ...avail, models, status: avail.status === 'loaded' && models.length === 0 ? 'empty' : avail.status };
}
