// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The pipeline settings the translation tests share.

import fs from 'fs';
import path from 'path';
import type { TranslationPipelineConfig, EnsembleConfig, RoutingConfig } from '../types';
import type { SenseEmbeddingsFile } from '../../dictionary/types';

export function loadSenseEmbeddings(dictionaryDir: string): SenseEmbeddingsFile {
  return JSON.parse(fs.readFileSync(path.join(dictionaryDir, 'sense_embeddings.json'), 'utf-8'));
}

export const DEFAULT_ENSEMBLE: EnsembleConfig = {
  w_e: 0.85,
  w_p: 0.15,
  phrase_match_function: 'token_sort_ratio',
  phrase_noise_floor: 0.50,
  phrase_aggregation: 'top_k_sum',
  phrase_top_k: 3,
};

export const DEFAULT_ROUTING: RoutingConfig = {
  top_score_threshold: 0.55,
  margin_threshold: 0.10,
  context_window_tokens: 100,
};

export const DEFAULT_CONFIG: TranslationPipelineConfig = {
  ensemble: DEFAULT_ENSEMBLE,
  routing: DEFAULT_ROUTING,
  llm_fallback: {
    enabled: false,
    provider: 'anthropic',
    model: 'claude-opus-4-7',
    endpoint: null,
    fallback_context_tokens: 500,
    max_retries: 2,
    timeout_seconds: 30,
    max_candidate_senses: 3,
  },
};
