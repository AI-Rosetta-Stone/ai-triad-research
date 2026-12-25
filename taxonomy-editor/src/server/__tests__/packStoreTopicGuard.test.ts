// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/2172 slice 2c, fail-closed step: harvest and calibration reach only the default topic's pack, so under another topic they refuse before any backend call. */

import { describe, it, expect, afterEach, vi } from 'vitest';

const topic = vi.hoisted(() => ({ id: 'ai-policy' }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), getRequestTopicId: () => topic.id }));
const getBackend = vi.hoisted(() => vi.fn(() => { throw new Error('backend reached'); }));
vi.mock('../storage/fileIO.js', async (orig) => ({ ...(await orig<typeof import('../storage/fileIO.js')>()), getBackend }));

import * as harvest from '../storage/harvestStore.js';
import * as calibration from '../storage/calibrationStore.js';
import { configureUserStoreScopes } from '../storage/userStoreScope.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const calls: Record<string, () => Promise<unknown>> = {
  harvestCreateConflict: () => harvest.harvestCreateConflict({ id: 'c1' }),
  harvestAddDebateRef: () => harvest.harvestAddDebateRef('n1', 'd1'),
  harvestUpdateSteelman: () => harvest.harvestUpdateSteelman('n1', 'safetyist', 't'),
  harvestAddVerdict: () => harvest.harvestAddVerdict('c1', {}),
  harvestQueueConcept: () => harvest.harvestQueueConcept({}),
  harvestSaveManifest: () => harvest.harvestSaveManifest({}),
  readCalibrationIntegrationLog: () => calibration.readCalibrationIntegrationLog(),
  listPendingCalibration: () => calibration.listPendingCalibration(),
  promoteCalibrationEntries: () => calibration.promoteCalibrationEntries('users/u1', ['d1'], 'admin'),
  rejectCalibrationEntries: () => calibration.rejectCalibrationEntries('users/u1', ['d1'], 'admin', 'r'),
  readCoreCalibrationEntries: () => calibration.readCoreCalibrationEntries(),
  readCoreLineageEnrichmentsMap: () => calibration.readCoreLineageEnrichmentsMap(),
  readUserLineageEnrichmentsMap: () => calibration.readUserLineageEnrichmentsMap('u1'),
  listPendingLineageEnrichments: () => calibration.listPendingLineageEnrichments(),
  promoteLineageEnrichments: () => calibration.promoteLineageEnrichments('users/u1', ['k'], 'admin'),
  rejectLineageEnrichments: () => calibration.rejectLineageEnrichments('users/u1', ['k'], 'admin', 'r'),
};

describe('default-pack stores under another topic (t/2172 2c)', () => {
  afterEach(() => { configureUserStoreScopes(null); topic.id = 'ai-policy'; getBackend.mockClear(); });

  it('covers every exported async function of both stores, so a new one is added here', () => {
    const exported = [...Object.entries(harvest), ...Object.entries(calibration)]
      .filter(([, v]) => typeof v === 'function' && v.constructor.name === 'AsyncFunction').map(([k]) => k);
    expect(Object.keys(calls).sort()).toEqual(exported.sort());
  });

  it.each(Object.keys(calls))('%s refuses with 403 and reaches no backend', async (name) => {
    configureUserStoreScopes({ requestContext: async () => nonAiTopicContext(), defaultTopicId: 'ai-policy', topicIds: () => ['ai-policy', 'energy-policy'], blobs: { get: vi.fn() } as never });
    topic.id = 'energy-policy';
    await expect(calls[name]!()).rejects.toMatchObject({ code: 'TOPIC_PACK_STORE_DEFAULT_ONLY', httpStatus: 403 });
    expect(getBackend).not.toHaveBeenCalled();
  });
});
