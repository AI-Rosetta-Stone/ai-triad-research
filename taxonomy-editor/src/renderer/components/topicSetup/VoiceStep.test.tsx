// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 5: each voice is approved on its own with the fields Set-CampPersona needs, and the test debate waits for all of them.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

const h = vi.hoisted(() => ({ voices: vi.fn(), run: vi.fn(), debate: vi.fn() }));
vi.mock('@bridge', () => ({
  api: {
    setTopicDraftWaiting: () => {},
    readTopicSetupVoices: h.voices,
    readTopicSetupTestDebate: h.debate,
    readTopicSetupCamps: () => Promise.resolve({ state: 'ok', camps: [{ key: 'builders', label: 'Builders' }], policyActions: true, empiricalFactCheck: true }),
    planTopicCommand: () => Promise.resolve({ ok: false }),
    runTopicCommand: h.run,
    cancelTopicCommand: vi.fn(),
    onTopicCommandProgress: () => () => {},
  },
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { VoiceStep } from './VoiceStep';
import { __resetTopicRunsForTests } from './useTopicStep';
import { AUTOSAVE_MS } from './useStepDraft';
import { VOICE_FIELDS, summaryOf, toSave, withField, type Voice } from './voiceDraft';

const full: Voice = VOICE_FIELDS.reduce<Voice>((voice, field) => withField(voice, field, field.path[0] === 'personality' ? 'Plain and practical. Says so.' : 'x'), {});
const flow = (state: string) => ({ schemaVersion: 1 as const, revision: 1, budgetUsd: 5, stages: { '5': { state, draft: { suggested: { personas: { builders: full } } } } }, flagged: [] });
const show = (state = 'in_progress') => render(<VoiceStep flow={flow(state) as never} onOpenStep={vi.fn()} onLeave={vi.fn()} onSaved={vi.fn()} onOpenSettings={vi.fn()} />);

/** The app's runner: one command at a time, Busy to a second one. `finish` ends the one running. */
function busyRunner() {
  const sent: string[] = [];
  let end: (() => void) | null = null;
  h.run.mockImplementation(({ command }: { command: string }) => {
    const answer = { command, calls: 0, costUsd: 0, done: [], remaining: [] };
    if (end) return Promise.resolve({ ...answer, status: 'Failed' });
    sent.push(command);
    return new Promise(done => { end = () => { end = null; done({ ...answer, status: 'Completed' }); }; });
  });
  return { sent, finish: () => end?.() };
}

describe('VoiceStep (t/3194)', () => {
  beforeEach(() => {
    __resetTopicRunsForTests();
    h.voices.mockReset().mockResolvedValue({ state: 'ok', voices: [{ camp: 'builders', persona: null }] });
    h.debate.mockReset().mockResolvedValue({ state: 'absent' });
    h.run.mockReset().mockResolvedValue({ command: 'x', status: 'Completed', calls: 0, costUsd: 0, done: [], remaining: [] });
  });
  afterEach(cleanup);

  it('shows the draft with its first sentence, and approves it without empty list lines', async () => {
    show();
    expect(await screen.findByText('Plain and practical.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hear them debate' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Never does (one per line)'), { target: { value: 'Shouts\n\nSneers\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve this voice' }));
    // The edit is saved first, then the voice.
    await waitFor(() => expect(h.run).toHaveBeenCalledTimes(2));
    expect(h.run.mock.calls[1][0]).toMatchObject({ command: 'Set-CampPersona', params: { Camp: 'builders', Persona: { anti_patterns: ['Shouts', 'Sneers'] } } });
  });

  it('names a camp that has no voice yet and offers to draft it', async () => {
    h.voices.mockResolvedValue({ state: 'ok', voices: [{ camp: 'builders', persona: null }, { camp: 'keepers', persona: null }] });
    show();
    expect(await screen.findByText('No voice yet for keepers.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Draft the missing voices' }));
    await waitFor(() => expect(h.run.mock.calls[0][0]).toMatchObject({ command: 'New-CampPersona' }));
  });

  it('will not approve a voice with a field left empty', async () => {
    show();
    fireEvent.change(await screen.findByLabelText('Signature'), { target: { value: ' ' } });
    expect(screen.getByRole('button', { name: 'Approve this voice' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Still empty: Signature.')).toBeTruthy();
  });

  it('offers the test debate once every voice is approved, and shows what was said', async () => {
    h.voices.mockResolvedValue({ state: 'ok', voices: [{ camp: 'builders', persona: full }] });
    h.debate.mockResolvedValue({ state: 'ok', file: 'd.json', transcript: [{ speaker: 'builders', type: 'statement', content: 'Build it now.' }] });
    show('approved');
    expect(await screen.findByText('Build it now.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hear them debate' }));
    await waitFor(() => expect(h.run.mock.calls[0][0]).toMatchObject({ command: 'Test-CampPersona' }));
  });

  it('saves an edit made during a test debate once the debate ends', async () => {
    h.voices.mockResolvedValue({ state: 'ok', voices: [{ camp: 'builders', persona: full }] });
    const running = busyRunner();
    show('approved');
    fireEvent.click(await screen.findByRole('button', { name: 'Hear them debate' }));
    await waitFor(() => expect(running.sent).toEqual(['Test-CampPersona']));
    fireEvent.change(screen.getByLabelText('Style'), { target: { value: 'Longer.' } });
    await new Promise(done => setTimeout(done, AUTOSAVE_MS + 300));
    expect(running.sent).toEqual(['Test-CampPersona']);
    running.finish();
    await waitFor(() => expect(running.sent).toEqual(['Test-CampPersona', 'Save-TopicDraft']), { timeout: 3000 });
    expect(screen.queryByText(/are not saved/)).toBeNull();
  });

  it('sends a command pressed during a save once, after the save', async () => {
    const running = busyRunner();
    show();
    fireEvent.change(await screen.findByLabelText('Style'), { target: { value: 'Longer.' } });
    await waitFor(() => expect(running.sent).toEqual(['Save-TopicDraft']), { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'Approve this voice' }));
    await new Promise(done => setTimeout(done, 50));
    expect(running.sent).toEqual(['Save-TopicDraft']);
    running.finish();
    await waitFor(() => expect(running.sent).toEqual(['Save-TopicDraft', 'Set-CampPersona']));
  });

  it('keeps what it does not show', () => {
    expect(toSave({ ...full, pov: 'builders' }).pov).toBe('builders');
    expect(summaryOf({ personality: 'No full stop' })).toBe('No full stop');
  });
});
