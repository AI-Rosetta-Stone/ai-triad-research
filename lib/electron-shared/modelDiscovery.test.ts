import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// In-memory ai-models.json backing store for the refreshAIModels merge test.
let fileContent = '';
vi.mock('fs', () => ({
  default: {
    readFileSync: () => fileContent,
    writeFileSync: (_path: string, data: string) => { fileContent = data; },
  },
}));

import { curateGeminiModels, curateClaudeModels, discoverClaudeModels, refreshAIModels, mergeDiscoveredModels } from './modelDiscovery.js';
import type { ModelEntry } from './modelDiscovery.js';

function model(name: string, displayName: string, methods = ['generateContent']) {
  return { name: `models/${name}`, displayName, supportedGenerationMethods: methods };
}

const REPRESENTATIVE_API_RESPONSE = [
  model('gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview'),
  model('gemini-3.1-flash-lite-preview', 'Gemini 3.1 Flash Lite Preview'),
  model('gemini-3-flash-preview', 'Gemini 3 Flash Preview'),
  model('gemini-2.5-pro', 'Gemini 2.5 Pro'),
  model('gemini-2.5-pro-preview-06-05', 'Gemini 2.5 Pro Preview'),
  model('gemini-2.5-flash', 'Gemini 2.5 Flash'),
  model('gemini-2.5-flash-lite', 'Gemini 2.5 Flash Lite'),
  model('gemini-2.5-flash-preview-04-17', 'Gemini 2.5 Flash Preview'),
  model('gemini-2.0-flash', 'Gemini 2.0 Flash'),
  model('gemini-1.5-pro', 'Gemini 1.5 Pro'),
  model('gemini-1.5-flash', 'Gemini 1.5 Flash'),
  // Non-Gemini families
  model('gemma-4-26b-it', 'Gemma 4 26B IT'),
  model('gemma-4-31b-it', 'Gemma 4 31B IT'),
  // Image/audio/robotics/agent/TTS
  model('nano-banana-pro', 'Nano Banana Pro'),
  model('nano-banana-pro-001', 'Nano Banana Pro'),
  model('nano-banana-pro-002', 'Nano Banana Pro'),
  model('nano-banana-2', 'Nano Banana 2'),
  model('nano-banana-2-001', 'Nano Banana 2'),
  model('lyria-3-clip-preview', 'Lyria 3 Clip Preview'),
  model('lyria-3-pro-preview', 'Lyria 3 Pro Preview'),
  model('gemini-2.5-flash-preview-tts', 'Gemini 2.5 Flash Preview TTS'),
  model('gemini-2.5-pro-preview-tts', 'Gemini 2.5 Pro Preview TTS'),
  model('gemini-3.1-flash-tts-preview', 'Gemini 3.1 Flash TTS Preview'),
  model('gemini-robotics-er-1.5-preview', 'Gemini Robotics ER 1.5 Preview'),
  model('gemini-robotics-er-1.6-preview', 'Gemini Robotics ER 1.6 Preview'),
  model('antigravity-agent-preview', 'Antigravity Agent Preview'),
  model('deep-research-max', 'Deep Research Max'),
  // Embedding-only (no generateContent)
  model('text-embedding-004', 'Text Embedding 004', ['embedContent']),
];

describe('curateGeminiModels', () => {
  it('returns exactly 3 entries: latest pro, flash, and flash-lite', () => {
    const result = curateGeminiModels(REPRESENTATIVE_API_RESPONSE);
    expect(result).toHaveLength(3);

    const ids = result.map(m => m.id).sort();
    expect(ids).toEqual([
      'gemini-3-flash-preview',
      'gemini-3.1-flash-lite-preview',
      'gemini-3.1-pro-preview',
    ]);
  });

  it('selects the highest version for each tier', () => {
    const result = curateGeminiModels(REPRESENTATIVE_API_RESPONSE);
    const pro = result.find(m => m.id.includes('-pro'));
    const flash = result.find(m => m.id.includes('-flash') && !m.id.includes('-flash-lite'));
    const lite = result.find(m => m.id.includes('-flash-lite'));

    expect(pro?.id).toBe('gemini-3.1-pro-preview');
    expect(flash?.id).toBe('gemini-3-flash-preview');
    expect(lite?.id).toBe('gemini-3.1-flash-lite-preview');
  });

  it('prefers shorter ID (stable alias) over dated preview at same version', () => {
    const models = [
      model('gemini-2.5-pro', 'Gemini 2.5 Pro'),
      model('gemini-2.5-pro-preview-06-05', 'Gemini 2.5 Pro Preview'),
      model('gemini-2.5-flash', 'Gemini 2.5 Flash'),
      model('gemini-2.5-flash-preview-04-17', 'Gemini 2.5 Flash Preview'),
      model('gemini-2.5-flash-lite', 'Gemini 2.5 Flash Lite'),
    ];
    const result = curateGeminiModels(models);
    const pro = result.find(m => m.id.includes('-pro'));
    const flash = result.find(m => m.id.includes('-flash') && !m.id.includes('-flash-lite'));

    expect(pro?.id).toBe('gemini-2.5-pro');
    expect(flash?.id).toBe('gemini-2.5-flash');
  });

  it('excludes non-Gemini families (gemma, nano-banana, lyria)', () => {
    const result = curateGeminiModels(REPRESENTATIVE_API_RESPONSE);
    for (const m of result) {
      expect(m.id).toMatch(/^gemini-\d/);
    }
  });

  it('excludes TTS, robotics, agent, and audio variants', () => {
    const result = curateGeminiModels(REPRESENTATIVE_API_RESPONSE);
    for (const m of result) {
      expect(m.id).not.toMatch(/tts|robotics|agent|audio/i);
    }
  });

  it('excludes models without generateContent support', () => {
    const models = [
      model('gemini-2.5-pro', 'Gemini 2.5 Pro', ['embedContent']),
      model('gemini-2.5-flash', 'Gemini 2.5 Flash'),
    ];
    const result = curateGeminiModels(models);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('gemini-2.5-flash');
  });

  it('returns fewer than 3 if a tier is absent', () => {
    const models = [
      model('gemini-2.5-flash', 'Gemini 2.5 Flash'),
      model('gemini-2.5-flash-lite', 'Gemini 2.5 Flash Lite'),
    ];
    const result = curateGeminiModels(models);
    expect(result).toHaveLength(2);
  });

  it('returns empty array when no models match', () => {
    const models = [
      model('gemma-4-26b-it', 'Gemma 4 26B IT'),
      model('nano-banana-pro', 'Nano Banana Pro'),
    ];
    expect(curateGeminiModels(models)).toEqual([]);
  });

  it('sets backend to gemini on all entries', () => {
    const result = curateGeminiModels(REPRESENTATIVE_API_RESPONSE);
    for (const m of result) {
      expect(m.backend).toBe('gemini');
    }
  });

  it('uses displayName as label', () => {
    const models = [model('gemini-2.5-pro', 'Gemini 2.5 Pro')];
    const result = curateGeminiModels(models);
    expect(result[0].label).toBe('Gemini 2.5 Pro');
  });

  it('eliminates duplicates like Nano Banana Pro x3 (not gemini-* IDs)', () => {
    const models = [
      model('nano-banana-pro', 'Nano Banana Pro'),
      model('nano-banana-pro-001', 'Nano Banana Pro'),
      model('nano-banana-pro-002', 'Nano Banana Pro'),
      model('gemini-2.5-flash', 'Gemini 2.5 Flash'),
    ];
    const result = curateGeminiModels(models);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('gemini-2.5-flash');
  });
});

// ── refreshAIModels: merge, don't replace (t/1711) ──────────────────────────────
// Regression for the recurring Z.AI outage: a refresh probes only gemini/claude/groq/
// openai/deepseek/ollama, so replacing config.models wholesale deleted the zai (and
// azure) backend, leaving defaults.zai -> zai-glm-5-2 dangling -> HTTP 1211. This test
// is RED on the old `config.models = newModels` and GREEN after the merge fix.

// A VALID, real-schema registry: fallbackChains keyed by MODEL-ID (as in the live
// ai-models.json + the configInvariant gate), every default resolves, every non-exempt
// default has a non-empty chain. The prior fixture keyed chains by backend and left
// defaults.azure dangling — harmless to the old merge test, but the t/2039 guard now
// correctly REFUSES such an invalid registry, so the write-path tests need a valid one.
const VALID_CONFIG = {
  backends: [
    { id: 'gemini', label: 'Gemini' },
    { id: 'azure', label: 'Azure' },
    { id: 'zai', label: 'Z.AI' },
  ],
  models: [
    { id: 'gemini-2.5-flash', apiModelId: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', backend: 'gemini' },
    { id: 'gemini-2.5-pro', apiModelId: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', backend: 'gemini' },
    { id: 'zai-glm-5-2', apiModelId: 'glm-5-2', label: 'GLM-5.2', backend: 'zai' },
    { id: 'azure-gpt-5', apiModelId: 'gpt-5', label: 'Azure GPT-5', backend: 'azure' },
  ],
  defaults: { gemini: 'gemini-2.5-flash', zai: 'zai-glm-5-2', azure: 'azure-gpt-5' },
  debateTiers: { _comment: 'basic = cheap; advanced = strong', premium: { zai: 'zai-glm-5-2' } },
  fallbackChains: {
    'gemini-2.5-flash': ['gemini-2.5-pro'],
    'zai-glm-5-2': ['gemini-2.5-flash'],
    'azure-gpt-5': ['gemini-2.5-flash'],
  },
  lastRefreshed: null,
};

// deep clone so each test mutates an isolated copy
const clone = <T>(o: T): T => JSON.parse(JSON.stringify(o));

describe('refreshAIModels — merge, not replace + write on clean (t/1711 / t/2039 AC-c,d)', () => {
  beforeEach(() => {
    fileContent = JSON.stringify(VALID_CONFIG);
    // No key for any backend + no network: probed backends fall back to existing entries,
    // and ollama's localhost probe fails fast — no real IO. The bug reproduces regardless.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in test'); }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('preserves non-probed backends (zai/azure) and writes cleanly (no repair warning)', async () => {
    const result = await refreshAIModels({ loadApiKey: () => null, repoRoot: '/fake' });
    const saved = JSON.parse(fileContent);

    // t/1711: the non-probed backend entries + their references survive the refresh.
    expect(saved.models.some((m: { id: string }) => m.id === 'zai-glm-5-2')).toBe(true);
    expect(saved.defaults.zai).toBe('zai-glm-5-2');
    expect(saved.backends.some((b: { id: string }) => b.id === 'zai')).toBe(true);
    expect(saved.backends.some((b: { id: string }) => b.id === 'azure')).toBe(true);
    expect(saved.debateTiers.premium.zai).toBe('zai-glm-5-2');
    expect(saved.fallbackChains['zai-glm-5-2']).toContain('gemini-2.5-flash'); // model-id keyed

    // t/2039 AC-c: clean success writes, bumps lastRefreshed, and reports no warning.
    expect(result.written).toBe(true);
    expect(result.configWarning).toBeUndefined();
    expect(saved.lastRefreshed).not.toBeNull();
  });

  it('does not reduce the models[] count for backends not probed', async () => {
    const before = JSON.parse(fileContent).models.filter((m: { backend: string }) => m.backend === 'zai').length;
    await refreshAIModels({ loadApiKey: () => null, repoRoot: '/fake' });
    const after = JSON.parse(fileContent).models.filter((m: { backend: string }) => m.backend === 'zai').length;
    expect(after).toBe(before);
    expect(after).toBeGreaterThan(0);
  });
});

// ── refreshAIModels: claude offline fallback is registry-derived, not hardcoded (t/3661) ────────
describe('refreshAIModels — claude fallback derives from ai-models.json (t/3661)', () => {
  beforeEach(() => {
    // no network → claude probe fails → the no-key/error fallback path is exercised
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in test'); }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('a claude model added to the registry appears in the offline fallback (proves future additions work)', async () => {
    const cfg = clone(VALID_CONFIG);
    cfg.backends.push({ id: 'claude', label: 'Claude' });
    // an id that was never in any hardcoded catalog — it can ONLY appear if the fallback derives from the registry
    cfg.models.push({ id: 'claude-future-99', apiModelId: 'claude-future-99', label: 'Claude Future 99', backend: 'claude' });
    fileContent = JSON.stringify(cfg);

    await refreshAIModels({ loadApiKey: () => null, repoRoot: '/fake' });
    const savedClaude = JSON.parse(fileContent).models
      .filter((m: { backend: string }) => m.backend === 'claude')
      .map((m: { id: string }) => m.id);
    expect(savedClaude).toContain('claude-future-99');
    expect(savedClaude).not.toContain('claude-opus-4-8'); // a former hardcoded id, absent from this fixture
  });

  it('a registry with NO claude models yields an EMPTY claude fallback — the removed hardcoded catalog does not resurface', async () => {
    const cfg = clone(VALID_CONFIG); // no claude models
    cfg.backends.push({ id: 'claude', label: 'Claude' });
    fileContent = JSON.stringify(cfg);

    await refreshAIModels({ loadApiKey: () => null, repoRoot: '/fake' });
    const savedClaude = JSON.parse(fileContent).models.filter((m: { backend: string }) => m.backend === 'claude');
    // pre-t/3661 getKnownClaudeModels() returned [claude-opus-4-8, claude-sonnet-4-5, claude-haiku-4-5] here.
    expect(savedClaude).toEqual([]);
  });
});

// ── refreshAIModels: repair pass + validate-before-write guard (t/2039) ─────────────
describe('refreshAIModels — repair + guard (t/2039)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in test'); }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('AC-a: prunes a dangling fallbackChains target and still writes', async () => {
    const cfg = clone(VALID_CONFIG);
    cfg.fallbackChains['gemini-2.5-flash'] = ['gemini-phantom', 'gemini-2.5-pro']; // phantom target
    fileContent = JSON.stringify(cfg);

    const result = await refreshAIModels({ loadApiKey: () => null, repoRoot: '/fake' });
    const saved = JSON.parse(fileContent);

    expect(result.written).toBe(true);
    expect(saved.fallbackChains['gemini-2.5-flash']).toEqual(['gemini-2.5-pro']); // phantom pruned
    expect(result.configWarning).toMatch(/pruned/);
    // the surviving chain is non-empty, so the gemini default is still guarded
    expect(saved.defaults.gemini).toBe('gemini-2.5-flash');
  });

  it('t/3553: a dangling default is NEVER silently repointed — refused as needs-human, file byte-unchanged', async () => {
    // Pre-t/3553 this repointed defaults.gemini to gemini-2.5-flash on its own: exactly the silent re-point
    // TL t/3553#1 and CL #2 forbid. `gemini-gone` was never a registry entry, so it has no family to succeed.
    const cfg = clone(VALID_CONFIG);
    cfg.defaults.gemini = 'gemini-gone';
    const original = JSON.stringify(cfg);
    fileContent = original;

    const result = await refreshAIModels({ loadApiKey: () => null, repoRoot: '/fake' });

    expect(result.written).toBe(false);
    expect(result.refusal?.reason).toBe('needs-human');
    expect(result.proposal?.changes).toEqual([{ slot: 'defaults.gemini', from: 'gemini-gone', to: null, family: null, reason: 'vendor-absent' }]);
    expect(result.configWarning).toContain('gemini-gone');
    expect(fileContent).toBe(original);
  });

  it('AC-b: REFUSES to write an unrepairable dangling default; on-disk file byte-unchanged', async () => {
    const cfg = clone(VALID_CONFIG);
    cfg.backends.push({ id: 'groq', label: 'Groq' });
    cfg.defaults.groq = 'groq-phantom'; // dangling; groq is probed but has NO models to repoint to
    const original = JSON.stringify(cfg);
    fileContent = original;

    const result = await refreshAIModels({ loadApiKey: () => null, repoRoot: '/fake' });

    expect(result.written).toBe(false);
    expect(result.configWarning).toContain('groq-phantom');
    expect(fileContent).toBe(original); // writeFileSync never called → byte-for-byte untouched
    // per-backend results are still populated on refuse (discovery ran; only the write is gated)
    expect(result.gemini).toBeDefined();
    expect(result.groq).toBeDefined();
  });

  it('AC-b2 (t/2039#3): REFUSES when a RESOLVING default is chain-less (guard via findChainlessDefaults)', async () => {
    // gpt-x is in models[] (resolves, so NOT dangling) but has no fallbackChain and no other
    // openai model to repoint to — this exercises the chainless-only refuse path at the
    // integration layer (AC-b covers the dangling path; validate.test.ts covers detection).
    const cfg = clone(VALID_CONFIG);
    cfg.backends.push({ id: 'openai', label: 'OpenAI' });
    cfg.models.push({ id: 'gpt-x', apiModelId: 'gpt-x', label: 'GPT-X', backend: 'openai' });
    cfg.defaults.openai = 'gpt-x';
    const original = JSON.stringify(cfg);
    fileContent = original;

    const result = await refreshAIModels({ loadApiKey: () => null, repoRoot: '/fake' });

    expect(result.written).toBe(false);
    expect(result.configWarning).toContain('gpt-x');
    expect(result.configWarning).toContain('has no fallbackChain');
    expect(fileContent).toBe(original); // byte-for-byte untouched
  });
});

// ── curateClaudeModels ─────────────────────────────────────────────────────────

function claudeModel(id: string, display_name = '') {
  return { id, display_name: display_name || id, type: 'model' };
}

describe('curateClaudeModels', () => {
  it('filters to claude-* models only', () => {
    const result = curateClaudeModels([
      claudeModel('claude-sonnet-4-6', 'Claude Sonnet 4.6'),
      claudeModel('gpt-4o', 'GPT-4o'),
      claudeModel('gemini-2.5-flash', 'Gemini 2.5 Flash'),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].apiModelId).toBe('claude-sonnet-4-6');
  });

  it('strips 8-digit date suffix from friendlyId', () => {
    const result = curateClaudeModels([
      claudeModel('claude-sonnet-4-6-20250514', 'Claude Sonnet 4.6'),
    ]);
    expect(result[0].id).toBe('claude-sonnet-4-6');
    expect(result[0].apiModelId).toBe('claude-sonnet-4-6-20250514');
  });

  it('applies claude-3-5 → claude-3.5 prefix transform', () => {
    const result = curateClaudeModels([
      claudeModel('claude-3-5-sonnet-20241022', 'Claude 3.5 Sonnet'),
    ]);
    expect(result[0].id).toBe('claude-3.5-sonnet');
  });

  it('deduplicates alias + dated variant, keeping longer apiModelId', () => {
    const result = curateClaudeModels([
      claudeModel('claude-sonnet-4-6', 'Sonnet 4.6 alias'),
      claudeModel('claude-sonnet-4-6-20250514', 'Sonnet 4.6'),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].apiModelId).toBe('claude-sonnet-4-6-20250514');
    expect(result[0].id).toBe('claude-sonnet-4-6');
  });

  it('excludes image/embed/tts/audio variants', () => {
    const result = curateClaudeModels([
      claudeModel('claude-image-gen-1'),
      claudeModel('claude-embed-v1'),
      claudeModel('claude-tts-1'),
      claudeModel('claude-audio-v1'),
      claudeModel('claude-sonnet-4-6', 'Claude Sonnet 4.6'),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].apiModelId).toBe('claude-sonnet-4-6');
  });

  it('sets backend to claude on all entries', () => {
    const result = curateClaudeModels([
      claudeModel('claude-sonnet-4-6', 'Claude Sonnet 4.6'),
      claudeModel('claude-haiku-4-5-20251001', 'Claude Haiku 4.5'),
    ]);
    for (const m of result) {
      expect(m.backend).toBe('claude');
    }
  });

  it('uses display_name as label', () => {
    const result = curateClaudeModels([claudeModel('claude-opus-4-8', 'Claude Opus 4.8')]);
    expect(result[0].label).toBe('Claude Opus 4.8');
  });

  it('returns empty array when no models match', () => {
    expect(curateClaudeModels([claudeModel('gpt-4'), claudeModel('gemini-2.5')])).toEqual([]);
  });
});

// ── discoverClaudeModels: catalog path ────────────────────────────────────────

describe('discoverClaudeModels — live catalog', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('returns curated models from /v1/models on success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          { id: 'claude-sonnet-4-6-20250514', display_name: 'Claude Sonnet 4.6', type: 'model' },
          { id: 'claude-haiku-4-5-20251001',  display_name: 'Claude Haiku 4.5',  type: 'model' },
        ],
      }),
    })));

    const result = await discoverClaudeModels('test-key');
    expect(result).toHaveLength(2);
    expect(result.map(m => m.id).sort()).toEqual(['claude-haiku-4-5', 'claude-sonnet-4-6']);
    expect(result.every(m => m.backend === 'claude')).toBe(true);
  });

  it('falls back to probe list on non-ok catalog response', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if ((url as string).includes('/v1/models')) {
        return { ok: false, status: 403, text: async () => 'forbidden' };
      }
      // probe calls also fail (no real network)
      throw new Error('no network');
    }));

    const result = await discoverClaudeModels('test-key');
    // Probe falls through with no valid models — result is empty (not an error).
    expect(Array.isArray(result)).toBe(true);
  });

  it('falls back to probe list on catalog network error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network error'); }));

    const result = await discoverClaudeModels('test-key');
    expect(Array.isArray(result)).toBe(true);
  });
});

describe('mergeDiscoveredModels — attribute-preserving refresh (t/3551; guards the t/3518 floors)', () => {
  const probed = new Set(['gemini', 'claude', 'groq', 'openai', 'deepseek', 'ollama']);

  // The registry carries curated fields the live catalog NEVER returns (discovery is {id,apiModelId,
  // label,backend} only). A bare replace wiped these, invisibly to verify:config (they're unreferenced).
  const existing = [
    { id: 'claude-fable-5',  apiModelId: 'claude-fable-5',  label: 'Claude Fable 5',  backend: 'claude', minTimeoutMs: 300000, picker: { order: 9 }, draft_test: 'passed' },
    { id: 'claude-opus-5',   apiModelId: 'claude-opus-5',   label: 'Claude Opus 5',   backend: 'claude', minTimeoutMs: 300000, picker: { order: 5 } },
    { id: 'claude-sonnet-5', apiModelId: 'claude-sonnet-5', label: 'Claude Sonnet 5', backend: 'claude', minTimeoutMs: 300000, picker: { order: 7 } },
    { id: 'claude-retired-4', apiModelId: 'claude-retired-4', label: 'Retired', backend: 'claude' }, // de-listed: absent from discovery below
    { id: 'moonshot-kimi',   apiModelId: 'kimi', label: 'Kimi', backend: 'moonshot', fixedTemperature: 1 }, // non-probed backend
  ] as unknown as ModelEntry[];

  // Live catalog: minimal entries, same ids (label refreshed) + one brand-new model; retired-4 gone.
  const discovered = [
    { id: 'claude-fable-5',  apiModelId: 'claude-fable-5',  label: 'Claude Fable 5 (live)',  backend: 'claude' },
    { id: 'claude-opus-5',   apiModelId: 'claude-opus-5',   label: 'Claude Opus 5 (live)',   backend: 'claude' },
    { id: 'claude-sonnet-5', apiModelId: 'claude-sonnet-5', label: 'Claude Sonnet 5 (live)', backend: 'claude' },
    { id: 'claude-new-6',    apiModelId: 'claude-new-6',    label: 'Claude New 6',           backend: 'claude' },
  ] as ModelEntry[];

  const merged = mergeDiscoveredModels(existing, discovered, probed);
  const byId = (id: string) => merged.find(m => m.id === id) as unknown as Record<string, unknown> | undefined;

  it('the 3 Claude-5 minTimeoutMs floors SURVIVE the refresh (t/3518 regression guard — a naive replace re-opens the P1)', () => {
    for (const id of ['claude-fable-5', 'claude-opus-5', 'claude-sonnet-5']) {
      expect(byId(id)?.minTimeoutMs).toBe(300000);
    }
  });

  it('picker ordering survives too (all 22 real entries carry it)', () => {
    expect(byId('claude-fable-5')?.picker).toEqual({ order: 9 });
  });

  it('the draft_test mark survives a refresh (t/3869)', () => {
    expect(byId('claude-fable-5')?.draft_test).toBe('passed');
  });

  it('the live catalog still WINS on core fields (label refreshed from discovery)', () => {
    expect(byId('claude-fable-5')?.label).toBe('Claude Fable 5 (live)');
  });

  it('a brand-new discovered model is added with no synthetic extras', () => {
    expect(byId('claude-new-6')).toBeDefined();
    expect(byId('claude-new-6')?.minTimeoutMs).toBeUndefined();
  });

  it('non-probed backends survive untouched (moonshot fixedTemperature kept)', () => {
    expect(byId('moonshot-kimi')?.fixedTemperature).toBe(1);
  });

  it('a genuinely de-listed model (absent from the live catalog) DROPS', () => {
    expect(byId('claude-retired-4')).toBeUndefined();
    expect(merged.map(m => m.id).sort()).toEqual(
      ['claude-fable-5', 'claude-new-6', 'claude-opus-5', 'claude-sonnet-5', 'moonshot-kimi'],
    );
  });
});

describe('mergeDiscoveredModels — ADDITIVE mode (t/3551 decision 2; drops nothing)', () => {
  const probed = new Set(['gemini', 'claude', 'groq', 'openai', 'deepseek', 'ollama']);
  const existing = [
    { id: 'claude-fable-5', apiModelId: 'claude-fable-5', label: 'Fable 5', backend: 'claude', minTimeoutMs: 300000 },
    { id: 'gemini-2.5-pro', apiModelId: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', backend: 'gemini', picker: { order: 3 } },
    { id: 'groq-old', apiModelId: 'old', label: 'Old', backend: 'groq' },
  ] as unknown as ModelEntry[];
  const discovered = [
    { id: 'claude-fable-5', apiModelId: 'claude-fable-5', label: 'Fable 5 (live)', backend: 'claude' }, // already present
    { id: 'claude-new-6',   apiModelId: 'claude-new-6',   label: 'New 6',          backend: 'claude' }, // NEW
    { id: 'groq-new',       apiModelId: 'gnew',           label: 'GNew',           backend: 'groq' },   // NEW
  ] as ModelEntry[];

  const merged = mergeDiscoveredModels(existing, discovered, probed, true);
  const byId = (id: string) => merged.find(m => m.id === id) as unknown as Record<string, unknown> | undefined;

  it('adds only NEW discovered ids and drops NOTHING', () => {
    expect(merged.map(m => m.id).sort()).toEqual(['claude-fable-5', 'claude-new-6', 'gemini-2.5-pro', 'groq-new', 'groq-old']);
  });

  it('every existing entry survives untouched — minTimeoutMs + picker kept, existing WINS (label not overwritten)', () => {
    expect(byId('claude-fable-5')?.minTimeoutMs).toBe(300000);
    expect(byId('claude-fable-5')?.label).toBe('Fable 5'); // additive does NOT replace existing — surface-only
    expect(byId('gemini-2.5-pro')?.picker).toEqual({ order: 3 });
  });

  it('cannot drop a model → cannot dangle a default / empty a chain (guard-refusal class gone by construction)', () => {
    for (const m of existing) expect(byId(m.id)).toBeDefined();
  });
});

describe('mergeDiscoveredModels — retired entries (t/3872)', () => {
  const existing = [
    { id: 'openai-gone', apiModelId: 'gone', label: 'Gone', backend: 'openai' },
    { id: 'openai-unlisted', apiModelId: 'unlisted', label: 'Unlisted', backend: 'openai' },
  ] as ModelEntry[];
  const discovered = [{ id: 'openai-new', apiModelId: 'new', label: 'New', backend: 'openai' }] as ModelEntry[];

  it('keeps a retired entry the vendor no longer lists, and drops any other', () => {
    const merged = mergeDiscoveredModels(existing, discovered, new Set(['openai']), false, new Set(['openai-gone']));
    expect(merged.map(m => m.id).sort()).toEqual(['openai-gone', 'openai-new']);
  });
});
