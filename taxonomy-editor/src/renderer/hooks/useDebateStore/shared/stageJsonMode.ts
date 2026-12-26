// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3433, t/3490: the app's binding of the shared rule (lib/debate/stageJsonMode.ts) to its bundled model registry.

import type { ModelRegistry } from '@lib/ai-client/registry';
import { stageJsonMode as sharedStageJsonMode } from '@lib/debate/stageJsonMode';
import aiModelsRegistry from '../../../../../../ai-models.json';

export function stageJsonMode(model: string): { jsonMode?: true } {
  return sharedStageJsonMode(model, aiModelsRegistry as unknown as ModelRegistry, 'debate-store');
}
