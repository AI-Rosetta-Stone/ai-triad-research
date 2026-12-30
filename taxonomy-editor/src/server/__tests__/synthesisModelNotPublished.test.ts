// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3745 (TL p/10#2585): the model that wrote a synthesis is recorded on the concluding entry for the owner only.
// Model ids are never published (t/196#25 item 6). The share-link half of this rule is in debateShareRoutes.test.ts.

import { describe, it, expect } from 'vitest';
import { narrowTranscriptMetadata } from '../community/argumentNetworkProjection.js';

describe('community publishing (t/3745)', () => {
  it('drops metadata.synthesis_model and keeps the synthesis', () => {
    const out = narrowTranscriptMetadata({ synthesis: { cruxes: [{ question: 'Q?' }] }, synthesis_model: 'claude-sonnet-5-6' });
    expect(out?.synthesis).toEqual({ cruxes: [{ question: 'Q?' }] });
    expect(JSON.stringify(out)).not.toContain('claude-sonnet-5-6');
    expect(out).not.toHaveProperty('synthesis_model');
  });
});
