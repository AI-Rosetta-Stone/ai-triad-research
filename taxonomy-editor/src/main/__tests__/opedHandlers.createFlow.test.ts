// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1034 (RefactorerComplex): characterization of the create-oped-set handler and fetchOpEdSourceBytes before they are
// split. Uses the real ActionableError so its fields can be read. Pins the Stage-A fetch failures (every reason, with
// its problem and next steps), the temp file and its cleanup, the wrap of other failures, the document path, every
// generator event (progress events, recorder lines, temp saves, finalize), the partial finalize on an early end or a
// throw, the abort wiring and the destroyed-sender guard.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import { app, ipcMain } from 'electron';
import { ActionableError } from '../../../../lib/debate/errors.js';

const mockSpawn = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ default: { spawn: mockSpawn }, spawn: mockSpawn }));
const mockFetchBinary = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/url-fetch/fetchUrlForPrompt.js', () => ({ fetchUrlForPromptBinary: (...a: unknown[]) => mockFetchBinary(...a) }));
const fsMocks = vi.hoisted(() => ({ writeFileSync: vi.fn(), rmSync: vi.fn() }));
vi.mock('fs', async () => { const actual = await vi.importActual<typeof import('fs')>('fs'); return { ...actual, default: { ...actual.default, writeFileSync: fsMocks.writeFileSync, rmSync: fsMocks.rmSync }, writeFileSync: fsMocks.writeFileSync, rmSync: fsMocks.rmSync }; });
vi.mock('os', () => ({ default: { tmpdir: () => '/tmp' }, tmpdir: () => '/tmp' }));
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() }, dialog: { showSaveDialog: vi.fn() }, BrowserWindow: { fromWebContents: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }, safeStorage: { isEncryptionAvailable: vi.fn(() => false) },
}));
const io = vi.hoisted(() => ({ saveOpEdSetTemp: vi.fn(), finalizeOpEdSet: vi.fn() }));
vi.mock('../opedIO.js', () => ({ ...io, loadOpEdSet: vi.fn(), saveOpEdSet: vi.fn(), deleteOpEdSet: vi.fn(), listOpEdSets: vi.fn(() => []) }));
const mockGenerate = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/oped/generate.js', () => ({ generateOpEdSet: (...a: unknown[]) => mockGenerate(...a) }));
vi.mock('../electronAIAdapter.js', () => ({ makeElectronAIAdapter: vi.fn(() => ({ generateText: vi.fn() })) }));
vi.mock('../fileIO.js', () => ({ PROJECT_ROOT: '/fake/root', getDataRootPath: vi.fn(() => '/fake/data'), resolveDataPath: vi.fn((p: string) => `/fake/data/${p}`) }));
const records = vi.hoisted(() => [] as Array<Record<string, any>>); // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }) }));
vi.mock('../../../../lib/electron-shared/safeId.js', () => ({ assertSafeId: vi.fn() }));

import { registerOpEdHandlers } from '../ipc/opedHandlers.js';

type Ev = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const handler = (ch: string) => (ipcMain.handle as ReturnType<typeof vi.fn>).mock.calls.find((c: unknown[]) => c[0] === ch)![1] as (...a: unknown[]) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function makeSender(destroyed = false) {
  const sent: Ev[] = [];
  return { sender: { id: 1, isDestroyed: () => destroyed, send: vi.fn((_c: string, d: Ev) => sent.push(d)) }, sent };
}
const params = { wordCount: 600, model: 'test-model' };
const member = (pov: string, extra: Ev = {}) => ({ pov, status: 'complete', headline: 'H', subtitle: 'S', body: 'B', wordCount: 12, grounding: [1, 2], byline: '', disclosure: '', rhetorical_meta: '', ...extra });
const gen = (events: Ev[], thenThrow?: Error) => async function* () { for (const e of events) yield e; if (thenThrow) throw thenThrow; };
const fetchOk = (contentType: string) => ({ ok: true, bytes: Buffer.from('bytes'), contentType, finalUrl: 'https://e.x' });
const flush = () => new Promise<void>(r => setImmediate(r));
function child() {
  const c = new EventEmitter() as EventEmitter & { stdin: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }; stdout: EventEmitter; stderr: EventEmitter; kill: ReturnType<typeof vi.fn> };
  c.stdin = { write: vi.fn(), end: vi.fn() }; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = vi.fn();
  return c;
}
const prep = (c: ReturnType<typeof child>, data: Ev) => { c.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', data }) + '\n')); c.emit('close', 0); };
const caught = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as ActionableError);
const rec = (m: string | RegExp) => records.find(r => (typeof m === 'string' ? r.message === m : m.test(r.message)));

beforeEach(() => {
  vi.clearAllMocks();
  io.saveOpEdSetTemp.mockReset();
  io.finalizeOpEdSet.mockReset();
  records.length = 0;
  mockGenerate.mockImplementation(gen([{ type: 'complete', set: { set_id: 'x', opeds: [] } }]));
  registerOpEdHandlers();
});

describe('create-oped-set Stage A: fetchOpEdSourceBytes (t/1034)', () => {
  const run = (payload: Ev = {}) => handler('create-oped-set')({ sender: makeSender().sender }, { topic: '', url: 'https://e.x/a', params, voices: ['accelerationist'], ...payload });
  const failWith = async (result: Ev) => { mockFetchBinary.mockResolvedValue({ ok: false, ...result }); return caught(run()); };

  it.each([
    [{ reason: 'http-error', status: 403 }, 'Could not fetch "https://e.x/a": server returned HTTP 403 Forbidden', [
      'The server blocked the request — the URL may restrict automated access',
      'Try a different publicly accessible URL for the same source',
      'Use the topic-based op-ed mode if the URL is behind a paywall or access control']],
    [{ reason: 'http-error', status: 500 }, 'Could not fetch "https://e.x/a": HTTP error (HTTP 500)', ['The server returned an error — check the URL is correct and publicly accessible']],
    [{ reason: 'http-error' }, 'Could not fetch "https://e.x/a": HTTP error', ['The server returned an error — check the URL is correct and publicly accessible']],
    [{ reason: 'timeout' }, 'Could not fetch "https://e.x/a": request timed out', ['The server did not respond in time — check the URL is accessible and try again']],
    [{ reason: 'ssrf-blocked' }, 'Could not fetch "https://e.x/a": the URL resolves to a private or restricted network address', ['Use a publicly accessible URL']],
    [{ reason: 'too-large' }, 'Could not fetch "https://e.x/a": the response body exceeds the size limit', ['Use a URL that points to a smaller document']],
    [{ reason: 'dns-failure' }, 'Could not fetch "https://e.x/a": dns-failure', ['Check the URL is correct and the page is publicly accessible']],
  ])('a failed fetch %j gives its problem and next steps', async (result, problem, nextSteps) => {
    const err = await failWith(result) as ActionableError & Ev;
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe('Fetch op-ed source material');
    expect(err.problem).toBe(problem);
    expect(err.location).toBe('opedHandlers → fetchOpEdSourceBytes');
    expect(err.nextSteps).toEqual(nextSteps);
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('a 403 is told apart from another http-error status', async () => {
    const err = await failWith({ reason: 'http-error', status: 404 });
    expect(err.problem).not.toContain('Forbidden');
  });

  it('a failed fetch records the Stage A error with the set id and the message, and frees the run', async () => {
    const err = await failWith({ reason: 'timeout' });
    const r = rec(/^Stage A source prep failed for set /)!;
    expect(r).toMatchObject({ type: 'system.error', component: 'opedHandlers', level: 'error' });
    expect(r.message).toMatch(/^Stage A source prep failed for set [0-9a-f-]{36}: /);
    expect(r.message).toContain('Could not fetch "https://e.x/a": request timed out');
    expect(r.error.name).toBe(err.name);
    expect(r.error.message).toContain(err.problem);
  });

  it('a non-ActionableError failure is wrapped with the Stage A goal, location and the URL hint', async () => {
    const boom = new TypeError('socket hang up');
    mockFetchBinary.mockRejectedValue(boom);
    const err = await caught(run()) as ActionableError & Ev;
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe('Prepare source material for op-ed set');
    expect(err.problem).toBe('socket hang up');
    expect(err.location).toBe('opedHandlers create-oped-set Stage A');
    expect(err.nextSteps).toEqual(['Check that the URL is publicly accessible']);
    expect(err.innerError).toBe(boom);
  });

  it.each([['application/pdf', '.pdf'], ['text/html; charset=utf-8', '.html'], ['application/octet-stream', '.bin']])('a %s source is written to a temp file ending %s and removed after the convert', async (ct, ext) => {
    mockFetchBinary.mockResolvedValue(fetchOk(ct));
    const c = child();
    mockSpawn.mockReturnValue(c);
    const p = run();
    await flush();
    const [writtenPath, bytes] = fsMocks.writeFileSync.mock.calls[0];
    expect(writtenPath).toMatch(new RegExp(`^[\\\\/]tmp[\\\\/]oped-source-[0-9a-f-]{36}\\${ext}$`));
    expect(bytes).toEqual(Buffer.from('bytes'));
    expect(fsMocks.rmSync).not.toHaveBeenCalled();
    prep(c, { SourceMarkdown: '# T' });
    await p;
    expect(fsMocks.rmSync).toHaveBeenCalledWith(writtenPath, { force: true });
    const stdin = JSON.parse(c.stdin.write.mock.calls[0][0]);
    expect(stdin).toMatchObject({ ContentPath: writtenPath, ContentType: ct, SourceUrl: 'https://e.x/a' });
  });

  it('the fetch gets the url and a timeout, and the converted markdown becomes the source material', async () => {
    mockFetchBinary.mockResolvedValue(fetchOk('text/html'));
    const c = child();
    mockSpawn.mockReturnValue(c);
    const p = run();
    await flush();
    prep(c, { SourceMarkdown: '# Article' });
    await p;
    expect(mockFetchBinary).toHaveBeenCalledWith('https://e.x/a', { timeoutMs: 360_000 });
    const req = mockGenerate.mock.calls[0][0];
    expect(req.sourceMaterial).toBe('# Article');
    expect(req.sourceUrl).toBe('https://e.x/a');
  });

  it('a convert result without markdown leaves the source material undefined; the temp file is still removed when the convert fails', async () => {
    mockFetchBinary.mockResolvedValue(fetchOk('text/html'));
    const c = child();
    mockSpawn.mockReturnValue(c);
    const p = run();
    await flush();
    prep(c, { SourceMarkdown: null });
    await p;
    expect(mockGenerate.mock.calls[0][0].sourceMaterial).toBeUndefined();
    fsMocks.rmSync.mockClear();
    const c2 = child();
    mockSpawn.mockReturnValue(c2);
    const p2 = caught(run());
    await flush();
    c2.emit('close', 1);
    const err = await p2;
    expect(err).toBeTruthy();
    expect(fsMocks.rmSync).toHaveBeenCalledTimes(1);
  });
});

describe('create-oped-set handler flow (t/1034)', () => {
  const create = (payload: Ev = {}, sender = makeSender()) => ({ sender, p: handler('create-oped-set')({ sender: sender.sender }, { topic: 'T', params, voices: ['accelerationist', 'safetyist'], ...payload }) as Promise<Ev> });

  it('returns the set id; a topic create fetches nothing and sends queued per voice', async () => {
    const { sender, p } = create();
    const out = await p;
    expect(out.set_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(mockFetchBinary).not.toHaveBeenCalled();
    expect(sender.sent.map(e => [e.stage, e.voice])).toEqual([['queued', 'accelerationist'], ['queued', 'safetyist']]);
    expect(sender.sent.every(e => e.set_id === out.set_id)).toBe(true);
    const req = mockGenerate.mock.calls[0][0];
    expect(req).toMatchObject({ set_id: out.set_id, topic: 'T', params, povs: ['accelerationist', 'safetyist'], sourceMaterial: undefined, sourceUrl: undefined, sourceName: undefined });
    expect(req.signal).toBeInstanceOf(AbortSignal);
    expect(mockGenerate.mock.calls[0][1]).toMatchObject({ promptsDir: expect.stringMatching(/oped[\\/]prompts$/), repoRoot: '/fake/root' });
  });

  it('a document source skips the fetch, sends preparing-source first and passes the text and name on', async () => {
    const { sender, p } = create({ documentSource: { text: 'DOC TEXT', name: 'doc.pdf' } });
    await p;
    expect(mockFetchBinary).not.toHaveBeenCalled();
    expect(sender.sent[0]).toMatchObject({ stage: 'preparing-source' });
    expect(sender.sent[0].voice).toBeUndefined();
    const req = mockGenerate.mock.calls[0][0];
    expect(req).toMatchObject({ sourceMaterial: 'DOC TEXT', sourceName: 'doc.pdf', sourceUrl: undefined });
  });

  it('every generator event gets its progress event and recorder line', async () => {
    mockGenerate.mockImplementation(gen([
      { type: 'grounding_done' },
      { type: 'grounding_failed', error: 'no net' },
      { type: 'voice_start', pov: 'accelerationist' },
      { type: 'voice_complete', pov: 'accelerationist', member: member('accelerationist') },
      { type: 'voice_failed', pov: 'safetyist', error: 'bad model' },
      { type: 'voice_cancelled', pov: 'skeptic' },
      { type: 'complete', set: { set_id: 'S', opeds: [] } },
    ]));
    const { sender, p } = create();
    const { set_id } = await p;
    const after = sender.sent.filter(e => e.stage !== 'queued');
    expect(after).toEqual([
      { set_id, stage: 'grounding' },
      { set_id, voice: 'accelerationist', stage: 'generating' },
      { set_id, voice: 'accelerationist', stage: 'complete' },
      { set_id, voice: 'safetyist', stage: 'failed', error: 'bad model' },
      { set_id, voice: 'skeptic', stage: 'cancelled' },
    ]);
    expect(rec(`Grounding failed for set ${set_id}: no net — continuing voice-only`)).toMatchObject({ type: 'system.error', component: 'opedHandlers', level: 'warn' });
    expect(rec(`Op-ed voice complete for set ${set_id} pov=accelerationist: wordCount=12 grounding=2`)).toMatchObject({ type: 'system.info', component: 'opedHandlers', level: 'info' });
    expect(rec(`Op-ed voice failed for set ${set_id} pov=safetyist: bad model`)).toMatchObject({ type: 'system.error', component: 'opedHandlers', level: 'error' });
    expect(io.finalizeOpEdSet).toHaveBeenCalledTimes(1);
    expect(io.finalizeOpEdSet).toHaveBeenCalledWith({ set_id: 'S', opeds: [] });
  });

  it('a completed voice is saved as a temp set with the members so far and the topic-mode provenance', async () => {
    mockGenerate.mockImplementation(gen([
      { type: 'voice_complete', pov: 'accelerationist', member: member('accelerationist') },
      { type: 'voice_complete', pov: 'safetyist', member: member('safetyist') },
      { type: 'complete', set: { set_id: 'S', opeds: [] } },
    ]));
    const { p } = create();
    const { set_id } = await p;
    expect(io.saveOpEdSetTemp).toHaveBeenCalledTimes(2);
    const first = io.saveOpEdSetTemp.mock.calls[0][0];
    expect(first).toMatchObject({ schema_version: 1, set_id, topic: 'T', params, source_mode: 'topic' });
    expect(first.created_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(first.opeds.map((m: Ev) => m.pov)).toEqual(['accelerationist']);
    expect(io.saveOpEdSetTemp.mock.calls[1][0].opeds.map((m: Ev) => m.pov)).toEqual(['accelerationist', 'safetyist']);
    expect('source_url' in first).toBe(false);
    expect('source_key_claims_count' in first).toBe(false);
    expect('source_name' in first).toBe(false);
  });

  it('a temp-save failure is swallowed and the run goes on', async () => {
    io.saveOpEdSetTemp.mockImplementation(() => { throw new Error('disk'); });
    mockGenerate.mockImplementation(gen([{ type: 'voice_complete', pov: 'accelerationist', member: member('accelerationist') }, { type: 'complete', set: { set_id: 'S', opeds: [] } }]));
    const { sender, p } = create();
    await p;
    expect(sender.sent.some(e => e.stage === 'complete')).toBe(true);
    expect(io.finalizeOpEdSet).toHaveBeenCalledTimes(1);
  });

  it('url mode carries the source url and the key-claims count (captured mid-stream) into the temp set; document mode carries the name', async () => {
    mockFetchBinary.mockResolvedValue(fetchOk('text/html'));
    const c = child();
    mockSpawn.mockReturnValue(c);
    mockGenerate.mockImplementation(gen([
      { type: 'source_brief_done', keyClaimsCount: 7 },
      { type: 'voice_complete', pov: 'accelerationist', member: member('accelerationist') },
      { type: 'complete', set: { set_id: 'S', opeds: [] } },
    ]));
    const { p } = create({ topic: '', url: 'https://e.x/a' });
    await flush();
    prep(c, { SourceMarkdown: 'm' });
    await p;
    expect(io.saveOpEdSetTemp.mock.calls[0][0]).toMatchObject({ source_mode: 'url', source_url: 'https://e.x/a', source_key_claims_count: 7 });
    io.saveOpEdSetTemp.mockClear();
    mockGenerate.mockImplementation(gen([{ type: 'voice_complete', pov: 'accelerationist', member: member('accelerationist') }, { type: 'complete', set: { set_id: 'S', opeds: [] } }]));
    await create({ documentSource: { text: 't', name: 'n.docx' } }).p;
    expect(io.saveOpEdSetTemp.mock.calls[0][0]).toMatchObject({ source_mode: 'document', source_name: 'n.docx' });
  });

  it('failed and cancelled voices count as members of a partial set', async () => {
    mockGenerate.mockImplementation(gen([{ type: 'voice_failed', pov: 'safetyist', error: 'x' }, { type: 'voice_cancelled', pov: 'skeptic' }]));
    const { p } = create();
    const { set_id } = await p;
    const partial = io.finalizeOpEdSet.mock.calls[0][0];
    expect(partial).toMatchObject({ schema_version: 1, set_id, topic: 'T', params, source_mode: 'topic' });
    expect(partial.opeds).toEqual([
      { pov: 'safetyist', status: 'failed', headline: '', subtitle: '', body: '', wordCount: 0, grounding: [], byline: '', disclosure: '', rhetorical_meta: '' },
      { pov: 'skeptic', status: 'cancelled', headline: '', subtitle: '', body: '', wordCount: 0, grounding: [], byline: '', disclosure: '', rhetorical_meta: '' },
    ]);
  });

  it('a generator that ends before complete persists the completed voices as a partial set; one with no voices persists nothing', async () => {
    mockGenerate.mockImplementation(gen([{ type: 'voice_complete', pov: 'accelerationist', member: member('accelerationist') }]));
    const { set_id } = await create().p;
    expect(io.finalizeOpEdSet).toHaveBeenCalledTimes(1);
    expect(io.finalizeOpEdSet.mock.calls[0][0]).toMatchObject({ set_id, opeds: [expect.objectContaining({ pov: 'accelerationist' })] });
    io.finalizeOpEdSet.mockClear();
    mockGenerate.mockImplementation(gen([]));
    await create().p;
    expect(io.finalizeOpEdSet).not.toHaveBeenCalled();
  });

  it('a generator that throws persists the partial set, rethrows, and a failing partial finalize is swallowed', async () => {
    mockGenerate.mockImplementation(gen([{ type: 'voice_complete', pov: 'accelerationist', member: member('accelerationist') }], new Error('gen died')));
    await expect(create().p).rejects.toThrow('gen died');
    expect(io.finalizeOpEdSet).toHaveBeenCalledTimes(1);
    io.finalizeOpEdSet.mockImplementation(() => { throw new Error('disk'); });
    await expect(create().p).rejects.toThrow('gen died');
  });

  it('cancel-oped-set aborts the signal of a running set and the run is then freed', async () => {
    let signal: AbortSignal | undefined;
    mockGenerate.mockImplementation(async function* (req: Ev) { signal = req.signal; await new Promise<void>(r => req.signal.addEventListener('abort', () => r())); });
    const { sender, p } = create();
    await flush();
    const setId = sender.sent[0].set_id;
    handler('cancel-oped-set')({}, setId);
    await p;
    expect(signal!.aborted).toBe(true);
    expect(() => handler('cancel-oped-set')({}, setId)).not.toThrow();
  });

  it('a destroyed sender receives no progress events', async () => {
    const dead = makeSender(true);
    mockGenerate.mockImplementation(gen([{ type: 'grounding_done' }, { type: 'complete', set: { set_id: 'S', opeds: [] } }]));
    await create({}, dead).p;
    expect(dead.sender.send).not.toHaveBeenCalled();
  });

  it('an invalid payload is refused before anything starts', async () => {
    await expect(handler('create-oped-set')({ sender: makeSender().sender }, { topic: '', params, voices: [] })).rejects.toThrow();
    expect(mockGenerate).not.toHaveBeenCalled();
  });
});

describe('create-oped-set from a web link in a packed build without the shim (t/3153)', () => {
  it('can-read-web-links answers the dialog the same way: no when packed without the shim, yes in a dev build (t/3228)', async () => {
    const electronApp = app as unknown as { isPackaged?: boolean };
    expect(await handler('can-read-web-links')({ sender: makeSender().sender })).toBe(true);
    electronApp.isPackaged = true;
    try {
      expect(await handler('can-read-web-links')({ sender: makeSender().sender })).toBe(false);
    } finally {
      delete electronApp.isPackaged;
    }
  });

  it('says why before fetching anything or starting PowerShell', async () => {
    const electronApp = app as unknown as { isPackaged?: boolean };
    electronApp.isPackaged = true;
    try {
      const err = await caught(handler('create-oped-set')({ sender: makeSender().sender }, { topic: '', url: 'https://e.x/a', params, voices: ['accelerationist'] }));
      expect(err.problem).toContain("can't read web links");
      expect(err.nextSteps[0]).toContain('add it under Document');
      expect(mockFetchBinary).not.toHaveBeenCalled();
      expect(mockSpawn).not.toHaveBeenCalled();
    } finally {
      delete electronApp.isPackaged;
    }
  });
});
