import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@bridge', () => ({
  api: {
    dumpFlightRecorder: vi.fn().mockResolvedValue({ filePath: '/tmp/unused.ndjson', filename: 'unused.ndjson' }),
    clipboardWriteText: vi.fn().mockResolvedValue(undefined),
    openFlightRecorderViewer: vi.fn().mockResolvedValue(undefined),
    reportError: vi.fn().mockResolvedValue(undefined),
  },
}));

type ContextRecord = {
  _type: 'context';
  app: Record<string, unknown>;
  device: Record<string, unknown>;
  windows: { main: Record<string, unknown> };
  debate: Record<string, unknown> | null;
  taxonomy: { loaded: Record<string, unknown>; dirty_files: string[]; save_error: unknown; edges_count: number };
  ai: Record<string, unknown>;
  embeddings?: Record<string, unknown>;
  diagnostics: Record<string, unknown>;
  auth: Record<string, unknown>;
  network: Record<string, unknown>;
  performance: Record<string, unknown>;
  sbom: Record<string, unknown>;
};

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
const originalOpener = Object.getOwnPropertyDescriptor(window, 'opener');
const originalMemory = Object.getOwnPropertyDescriptor(performance, 'memory');

function installStores(communityReadOnly: boolean, hasActiveDebate = true): void {
  const activeDebate = hasActiveDebate ? {
    id: 'debate-1',
    phase: 'debate',
    adaptive_staging: { phase_state: { current_phase: 'argumentation' } },
    transcript: [{}, {}],
    argument_network: { nodes: [{}, {}, {}] },
    convergence_signals: [{}, {}],
    protocol_id: 'structured',
  } : null;
  const state = {
    activeDebate,
    debateModel: 'model-test',
    debateTemperature: 0.4,
    debateGenerating: true,
    communityReadOnly,
    diagnosticsEnabled: true,
    selectedDiagEntry: 'entry-7',
  };
  const taxonomy = {
    activeTab: 'safetyist',
    toolbarPanel: 'argument-network',
    selectedNodeId: 'saf-b-001',
    accelerationist: { nodes: [{}] },
    safetyist: { nodes: [{}, {}] },
    skeptic: { nodes: [] },
    situations: { nodes: [{}, {}, {}] },
    dirty: new Set(['safetyist.json']),
    saveError: 'save failed',
    edgesFile: { edges: [{}, {}] },
    aiBackend: 'gemini',
    geminiModel: 'gemini-test',
  };
  (window as unknown as { __ZUSTAND_STORES__?: unknown }).__ZUSTAND_STORES__ = {
    debate: { getState: () => state },
    taxonomy: { getState: () => taxonomy },
  };
}

function installElectronAPI(): void {
  (window as unknown as { electronAPI?: unknown }).electronAPI = {
    processVersions: { node: '20.1', electron: '35.2', chrome: '132', v8: '13.1' },
    osPlatform: 'linux',
    osArch: 'arm64',
    osRelease: '6.8',
    appPath: 'C:/Users/jsnov/AppData/Local/app',
    getEmbeddingInfo: () => Promise.resolve({ backend: 'fastembed', execution_provider: 'cpu', calibration_version: 7 }),
  };
}

async function startRecorder() {
  // t/1970 S2a: `vi.resetModules()` above gives this test a fresh `documentTopic` module, unbound; the entry point binds it once in production, so stand for it here (the dump's loaded counts read the document topic).
  const { bindDocumentTopic } = await import('../../topic/documentTopic.js');
  const { BUILTIN_AI_CONTEXT } = await import('@lib/topic/browser');
  bindDocumentTopic(BUILTIN_AI_CONTEXT);
  const { initFlightRecorder } = await import('../flightRecorderInit.js');
  return initFlightRecorder();
}

function readContext(recorder: { buildDump: (trigger: 'manual') => { ndjson: string } }): ContextRecord {
  const records = recorder.buildDump('manual').ndjson.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  const context = records.find(record => record._type === 'context');
  if (!context) throw new Error('The dump did not contain a context record');
  return context as unknown as ContextRecord;
}

describe('flight recorder context provider characterization', () => {
  beforeEach(() => {
    vi.resetModules();
    sessionStorage.clear();
    window.location.hash = '';
    delete (window as unknown as { __ZUSTAND_STORES__?: unknown }).__ZUSTAND_STORES__;
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    delete (window as unknown as { __BUILD_FINGERPRINT?: string }).__BUILD_FINGERPRINT;
    Object.defineProperty(window, 'opener', { value: {}, configurable: true });
    Object.defineProperty(window, 'matchMedia', { value: () => ({ matches: false }), configurable: true });
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    delete (performance as Performance & { memory?: unknown }).memory;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia);
    else delete (window as unknown as { matchMedia?: unknown }).matchMedia;
    if (originalOpener) Object.defineProperty(window, 'opener', originalOpener);
    else delete (window as unknown as { opener?: unknown }).opener;
    if (originalMemory) Object.defineProperty(performance, 'memory', originalMemory);
    else delete (performance as Performance & { memory?: unknown }).memory;
    delete (window as unknown as { __ZUSTAND_STORES__?: unknown }).__ZUSTAND_STORES__;
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    delete (window as unknown as { __BUILD_FINGERPRINT?: string }).__BUILD_FINGERPRINT;
  });

  it('records the populated Electron context, including a community debate and runtime metadata', async () => {
    installStores(true);
    installElectronAPI();
    (window as unknown as { __BUILD_FINGERPRINT?: string }).__BUILD_FINGERPRINT = 'fingerprint-1';
    Object.defineProperty(performance, 'memory', { value: { usedJSHeapSize: 3 * 1048576, totalJSHeapSize: 8 * 1048576 }, configurable: true });

    const recorder = await startRecorder();
    await new Promise(resolve => setTimeout(resolve, 0));
    const context = readContext(recorder);

    expect(context.app).toMatchObject({
      version: expect.any(String),
      build_date: expect.any(String),
      build_commit_sha: expect.any(String),
      build_fingerprint: 'build-fingerprint-1',
      platform: 'linux',
      arch: 'arm64',
      os: 'linux',
      os_version: '6.8',
    });
    expect(context.device.standalone).toBe(false);
    expect(context.windows.main).toEqual({ active_tab: 'safetyist', toolbar_panel: 'argument-network', selected_node_id: 'saf-b-001' });
    expect(Object.keys(context.debate ?? {})).toEqual([
      'id', 'source', 'phase', 'adaptive_phase', 'transcript_length', 'an_nodes', 'model', 'temperature',
      'is_generating', 'convergence_signals_count', 'protocol', 'calibration_version',
    ]);
    expect(context.debate).toMatchObject({
      id: 'debate-1',
      source: 'community',
      phase: 'debate',
      adaptive_phase: 'argumentation',
      transcript_length: 2,
      an_nodes: 3,
      model: 'model-test',
      temperature: 0.4,
      is_generating: true,
      convergence_signals_count: 2,
      protocol: 'structured',
      calibration_version: 7,
    });
    expect(context.taxonomy).toMatchObject({
      loaded: { accelerationist: 1, safetyist: 2, skeptic: 0, situations: 3 },
      dirty_files: ['safetyist.json'],
      save_error: 'save failed',
      edges_count: 2,
    });
    expect(context.ai).toEqual({ backend: 'gemini', model: 'gemini-test' });
    expect(context.embeddings).toEqual({ backend: 'fastembed', execution_provider: 'cpu' });
    expect(context.diagnostics).toEqual({ enabled: true, selected_entry: 'entry-7' });
    expect(context.auth).toEqual({ mode: 'local', user_type: 'authenticated' });
    expect(context.performance).toMatchObject({ heap_used_mb: 3, heap_total_mb: 8 });
    expect(context.sbom).toMatchObject({ node: '20.1', electron: '35.2', chrome: '132', v8: '13.1' });
    expect(context.sbom).toEqual(expect.objectContaining({
      react: expect.any(String),
      zustand: expect.any(String),
      vite: expect.any(String),
      typescript: expect.any(String),
    }));
  });

  it('uses personal and unknown fallbacks when stores are available in a web window', async () => {
    installStores(false);
    const recorder = await startRecorder();
    const context = readContext(recorder);

    expect(context.debate).toMatchObject({ source: 'personal', id: 'debate-1' });
    expect(context.auth).toEqual({ mode: 'unknown', user_type: 'unknown' });
    expect(context.embeddings).toBeUndefined();
    expect(context.performance.heap_used_mb).toBeUndefined();
    expect(context.performance.heap_total_mb).toBeUndefined();
  });

  it('records a null debate when there is no active debate', async () => {
    installStores(false, false);
    const recorder = await startRecorder();
    expect(readContext(recorder).debate).toBeNull();
  });

  it('returns an empty context without throwing when stores are not ready', async () => {
    installElectronAPI();
    const recorder = await startRecorder();
    expect(recorder.getSummary()).toMatchObject({ event_count: 1, debate_id: undefined });
  });

  it('returns an empty context when a store read throws', async () => {
    installElectronAPI();
    (window as unknown as { __ZUSTAND_STORES__?: unknown }).__ZUSTAND_STORES__ = {
      debate: { getState: () => ({}) },
      taxonomy: { getState: () => { throw new Error('store unavailable'); } },
    };
    const recorder = await startRecorder();
    expect(recorder.getSummary()).toMatchObject({ event_count: 1, debate_id: undefined });
  });
});
