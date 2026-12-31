// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3889: the model list without one model. A live list that had only that model reads as empty.

import type { AvailableModelsResult } from '../../hooks/useAvailableModels';

export function withoutModel(avail: AvailableModelsResult, excluded: string | undefined): AvailableModelsResult {
  if (!excluded || !avail.models.some((m) => m.value === excluded)) return avail;
  const models = avail.models.filter((m) => m.value !== excluded);
  return { ...avail, models, status: avail.status === 'loaded' && models.length === 0 ? 'empty' : avail.status };
}
