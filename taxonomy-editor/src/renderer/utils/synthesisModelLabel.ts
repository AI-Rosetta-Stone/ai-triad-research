// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3745: the name a person reads for a model that wrote, or failed to write, a synthesis. Never the internal id when we can
// help it: a registry model shows its label, and a local model (even one no longer installed) shows its own name.

import { getModelRegistry } from '../hooks/useDebateStore/shared/modelConfig';

export function synthesisModelLabel(id: string): string {
  const known = getModelRegistry().models.find(m => m.id === id) as { label?: string; picker?: { label?: string } } | undefined;
  const label = known?.picker?.label ?? known?.label;
  if (label) return label.replace(/ \(default\)$/, '');
  const local = /^ollama:[^:]+:(.+)$/.exec(id); // a model found on an Ollama server: ollama:<server>:<name>
  return local ? local[1] : id;
}
