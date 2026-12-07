// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The Ollama server URL field's rules (t/1517), apart from the component so they are unit-tested in node.

/** Must equal lib's OLLAMA_DEFAULT_BASE_URL (pinned by ollamaPicker.test.ts); the renderer doesn't import the registry. */
export const OLLAMA_DEFAULT_URL = 'http://localhost:11434';
export const SCHEME_ERROR = 'Enter a full address, such as http://192.168.1.20:11434';

export function hasHttpScheme(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}
