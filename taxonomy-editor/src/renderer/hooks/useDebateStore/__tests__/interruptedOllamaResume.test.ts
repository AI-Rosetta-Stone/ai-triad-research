// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3428: a debate on an Ollama server's model, interrupted during the openings and reopened after a restart,
// must list that server's models before it resumes, and resume the openings rather than cross-respond.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Harness FIRST so its hoisted vi.mock registrations run before the store imports.
import { resetStore, makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { clearDynamicModels, dynamicModelId, resolveBackend } from '@lib/ai-client/registry';
import { clearOllamaModelsCache } from '../../useAvailableModels';

const BASE = 'http://ollama.example:11434';
const WIRE = 'qwen4:35b';

const afterRecoveryTimer = () => new Promise((r) => setTimeout(r, 200));

describe('reopening an interrupted Ollama debate (t/3428)', () => {
  let order: string[];
  let id: string;

  beforeEach(() => {
    resetStore();
    clearOllamaModelsCache();
    order = [];
    id = dynamicModelId(BASE, WIRE); // nothing is registered: that is the state after a restart
    Object.assign(mockApi, {
      listOllamaModels: vi.fn(async () => { order.push('list'); return { models: [{ id, apiModelId: WIRE, backend: 'ollama', baseUrl: BASE }] }; }),
    });
    useDebateStore.setState({
      crossRespond: vi.fn(async () => { order.push('crossRespond'); }) as never,
      runOpeningStatements: vi.fn(async () => { order.push(`openings:${resolveBackend(id, null)}`); }) as never,
    });
  });

  afterEach(() => {
    clearDynamicModels();
    clearOllamaModelsCache();
    vi.clearAllMocks();
  });

  async function reopen(phase: 'opening' | 'debate'): Promise<void> {
    mockApi.loadDebateSession.mockResolvedValue(makeSession({
      id: `d-${phase}`,
      phase,
      debate_model: id,
      active_povers: ['accelerationist', 'safetyist', 'skeptic'],
      transcript: [],
      interrupted_turn: { speaker: 'safetyist', phase, round: 0, timestamp: '2026-05-01T00:00:00.000Z' },
    }));
    await useDebateStore.getState().loadDebate(`d-${phase}`);
    await afterRecoveryTimer();
  }

  it('interrupted in the openings: lists the server first, then resumes the openings', async () => {
    await reopen('opening');
    expect(order).toEqual(['list', 'openings:ollama']);
  });

  it('interrupted in the debate: lists the server first, then cross-responds', async () => {
    await reopen('debate');
    expect(order).toEqual(['list', 'crossRespond']);
  });
});
