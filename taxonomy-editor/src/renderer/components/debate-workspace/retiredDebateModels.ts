// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3015: a saved debate's own model fields can name a model a registry refresh removed. These are the pure
// parts: find those ids, and rewrite them when the person picks a current model.

type Models = Record<string, string>;

/** The model fields of a saved debate that this notice reads and may rewrite. */
export interface DebateModelFields {
  debate_model?: string;
  speaker_models?: Models;
  stage_models?: Models;
  initial_speaker_models?: Models;
}

/** Local Ollama ids (`ollama:<host>:<model>`) are discovered at run time, never listed in the registry. */
function isDynamicModel(id: string): boolean {
  return id.startsWith('ollama:');
}

/** Each distinct model id the debate names that the registry no longer lists, in first-seen order. */
export function findRetiredDebateModels(debate: DebateModelFields, registered: { has(id: string): boolean }): string[] {
  const named = [debate.debate_model, ...Object.values(debate.speaker_models ?? {}), ...Object.values(debate.stage_models ?? {})];
  const retired: string[] = [];
  for (const id of named) {
    if (id && !registered.has(id) && !isDynamicModel(id) && !retired.includes(id)) retired.push(id);
  }
  return retired;
}

function swap(models: Models | undefined, retired: ReadonlySet<string>, replacement: string): Models | undefined {
  if (!models) return models;
  return Object.fromEntries(Object.entries(models).map(([k, v]) => [k, retired.has(v) ? replacement : v]));
}

/** The debate's model fields with every retired id replaced. The speakers' original assignments are kept in
 *  `initial_speaker_models` (never overwritten once set); each turn's own entry keeps the model that produced it. */
export function replaceRetiredDebateModels(debate: DebateModelFields, retired: readonly string[], replacement: string): DebateModelFields {
  const gone = new Set(retired);
  const next: DebateModelFields = {
    debate_model: debate.debate_model && gone.has(debate.debate_model) ? replacement : debate.debate_model,
    speaker_models: swap(debate.speaker_models, gone, replacement),
    stage_models: swap(debate.stage_models, gone, replacement),
  };
  if (debate.speaker_models) next.initial_speaker_models = debate.initial_speaker_models ?? debate.speaker_models;
  return next;
}
