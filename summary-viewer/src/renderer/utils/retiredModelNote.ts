// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3880: the visible note for a saved model id the catalog retired and named a replacement for.
// Pure and DOM-free: the store feeds it the catalog and the saved choice, it returns the note text or
// null when there is nothing honest to say. Wording and placement are Design's (p/426): display names,
// falling back to the id; a company line when the replacement comes from a different provider.
export interface RetiredNoteCatalog {
  models: { id: string; label: string; backend: string }[];
  backends: { id: string; label: string }[];
  /** ai-models.json's retiredModels: retired id -> replacement id. Empty when the catalog predates it. */
  retiredModels: Record<string, string>;
  /** t/3880: retired id -> display name, kept by the store so the note can name the retired model. */
  retiredLabels?: Record<string, string>;
  knownIds: { has(id: string): boolean };
}

function labelOf(models: RetiredNoteCatalog['models'], id: string): string | undefined {
  return models.find(m => m.id === id)?.label;
}

function backendOf(models: RetiredNoteCatalog['models'], id: string): string | undefined {
  return models.find(m => m.id === id)?.backend;
}

/** The provider's name without its parenthetical: "Moonshot (Kimi)" -> "Moonshot". */
function companyOf(backends: RetiredNoteCatalog['backends'], backendId: string): string | undefined {
  return backends.find(b => b.id === backendId)?.label.split(' (')[0];
}

/**
 * The note text, or null when the saved id is still known, the catalog names no replacement for it, or the
 * named replacement is not itself in the catalog (the note would promise a model the app cannot run).
 */
export function buildRetiredModelNote(
  storedId: string | null,
  storedBackend: string,
  catalog: RetiredNoteCatalog,
): string | null {
  if (!storedId) return null;
  if (catalog.knownIds.has(storedId)) return null;
  const replacement = catalog.retiredModels[storedId];
  if (!replacement || !catalog.knownIds.has(replacement)) return null;

  const oldLabel = labelOf(catalog.models, storedId) ?? catalog.retiredLabels?.[storedId] ?? storedId;
  const newLabel = labelOf(catalog.models, replacement) ?? replacement;
  let text = `${oldLabel} has been retired. Using ${newLabel} instead.`;

  const newBackend = backendOf(catalog.models, replacement);
  if (newBackend && newBackend !== storedBackend) {
    const company = companyOf(catalog.backends, newBackend);
    if (company) text += ` Your text now goes to ${company}.`;
  }
  return text;
}