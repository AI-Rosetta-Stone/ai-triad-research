// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The line an export puts under a synthesis heading when another model than the debate's wrote it (t/3745). The concluding entry
 * carries `metadata.synthesis_model` (a model id) only in that case.
 */

import registry from '../../ai-models.json' with { type: 'json' };

/** The prefix of a local model's id (ai-client/registry.ts `dynamicModelId`; the test builds one through it). */
const LOCAL_ID_PREFIX = 'ollama:';

/** A model's name as a person knows it. A local model's id is `ollama:<host hash>:<name>`: its name needs no installed server. */
function writerName(id: string): string {
  if (id.startsWith(LOCAL_ID_PREFIX)) {
    const nameStart = id.indexOf(':', LOCAL_ID_PREFIX.length) + 1;
    if (nameStart > 0) return id.slice(nameStart);
  }
  return registry.models.find(m => m.id === id)?.label ?? id;
}

/** `Synthesis written by <model label>.`, or null when the entry names no synthesis model. */
export function synthesisWriterLine(entry: { metadata?: unknown } | undefined): string | null {
  const id = (entry?.metadata as { synthesis_model?: unknown } | undefined)?.synthesis_model;
  return typeof id === 'string' && id ? `Synthesis written by ${writerName(id)}.` : null;
}
