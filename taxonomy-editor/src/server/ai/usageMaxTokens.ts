// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { UsageConfig } from '../../../../lib/ai-client/index.js';

/** t/1906: only a caller's explicit maxTokens override reaches the provider (the registry's own value stays unused, as before). */
export function explicitMaxTokens(overrides: Partial<UsageConfig> | undefined): { maxTokens?: number } {
  return overrides?.maxTokens != null ? { maxTokens: overrides.maxTokens } : {};
}
