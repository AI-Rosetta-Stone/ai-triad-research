// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import registry from '../../../../../ai-models.json';

describe('Test my draft and Ollama models (t/3809#26)', () => {
  it('no Ollama model is marked for drafts until the cloud warning lines exist', () => {
    const models = registry.models as Array<{ id: string; backend: string; draft_test?: string }>;
    const ollama = models.filter(m => m.backend === 'ollama');
    // Guards the filter itself: with no Ollama entries the check below would pass for nothing.
    expect(ollama.length).toBeGreaterThan(0);

    expect(
      ollama.filter(m => 'draft_test' in m).map(m => m.id),
      'Before an Ollama model gets a draft_test mark, build Design\'s lines for models that run in '
      + 'Ollama\'s cloud (t/3858#3 and #7), using the `remote` flag from t/3873.',
    ).toEqual([]);
  });
});
