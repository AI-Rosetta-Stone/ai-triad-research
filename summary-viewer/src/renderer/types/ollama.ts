// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Shapes shared by main and renderer for the live Ollama model list (t/1517). A subset of lib's DynamicModelEntry,
// so the renderer never imports the registry.

export interface OllamaUiModel {
  /** The overlay id, `ollama:<host hash>:<name>`: what the app stores and passes to generateContent. */
  id: string;
  /** The Ollama model name (the wire name). */
  apiModelId: string;
  /** Picker label (name, parameter size, quantization). */
  label: string;
}

export interface OllamaListResult {
  /** The normalized server URL that was asked. */
  baseUrl: string;
  models: OllamaUiModel[];
  /** Set when the server could not be listed; already free of credentials. */
  error?: string;
  /** True when the server answered with something that is not an Ollama model list. */
  notOllama?: true;
}
