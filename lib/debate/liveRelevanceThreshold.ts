import { getGlobalRecorder } from '../flight-recorder/index.js';
import { DEFAULT_RELEVANCE_THRESHOLD } from './constants.js';

/**
 * t/1260: the calibration record must log the threshold the selector actually used. Selection reads
 * calibration-config.json relevance.embedding_threshold; logging the constant DEFAULT_RELEVANCE_THRESHOLD
 * made the record disagree with it and made the optimizer step from the constant, not the live value.
 * Falls back to the constant, with a WARN, only when the config has no relevance threshold.
 */
export function liveRelevanceThreshold(weights: { relevance?: { embedding_threshold?: number } }): number {
  const live = weights.relevance?.embedding_threshold;
  if (typeof live === 'number' && Number.isFinite(live)) return live;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'debate-engine', level: 'warn',
    message: `calibration record: calibration-config.json has no relevance.embedding_threshold, so the logged relevance_threshold is the default ${DEFAULT_RELEVANCE_THRESHOLD}, not a value the selector read (t/1260)`,
  });
  return DEFAULT_RELEVANCE_THRESHOLD;
}
