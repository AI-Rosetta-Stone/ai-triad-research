// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The one test for "this model is a Gemini Flash-Lite" (t/3634, t/3834). Browser-safe.

import { resolveBackend, type ModelRegistry } from '../ai-client/registry.js';

/** The backend comes from the registry, never from the id's prefix. */
export const isGeminiFlashLite = (model: string, registry: Pick<ModelRegistry, 'models'> | null): boolean =>
  resolveBackend(model, registry) === 'gemini' && /-flash-lite(-|$)/.test(model);
