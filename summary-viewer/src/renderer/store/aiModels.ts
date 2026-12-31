// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// AI backend, model types, and dynamic model catalog — mirrors taxonomy-editor pattern.
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { buildRetiredModelNote } from '../utils/retiredModelNote';

export type AIBackend = 'gemini' | 'claude' | 'groq' | 'openai' | 'ollama' | 'moonshot' | 'xai' | 'zai';
export type AIModel = string;

export interface AIModelEntry { value: AIModel; label: string }

export const AI_BACKENDS: { value: AIBackend; label: string }[] = [
  { value: 'gemini', label: 'Google Gemini' },
  { value: 'claude', label: 'Anthropic Claude' },
  { value: 'groq', label: 'Groq' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'ollama', label: 'Ollama' },
  // t/3704: the registry's own backends; the catalog rebuild replaces these labels at runtime.
  { value: 'moonshot', label: 'Moonshot (Kimi)' },
  { value: 'xai', label: 'xAI (Grok)' },
  { value: 'zai', label: 'Z.AI (GLM)' },
];

export const MODELS_BY_BACKEND: Record<AIBackend, AIModelEntry[]> = {
  gemini: [
    // t/785: gemini-2.5-flash is shut down Dec 1, 2026; the registry's successor is the default.
    { value: 'gemini-3.5-flash-lite', label: '3.5 Flash Lite' },
    { value: 'gemini-3.6-flash', label: '3.6 Flash' },
  ],
  claude: [
    // t/781: claude-sonnet-4-5 retires Nov 30, 2026; ids follow the registry (aiModels.test.ts guards it).
    { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
    { value: 'claude-haiku-4-5', label: 'Haiku 4.5 (fastest)' },
  ],
  groq: [
    { value: 'groq-openai-gpt-oss-120b', label: 'GPT-OSS 120B' },
  ],
  openai: [
    { value: 'openai-gpt-5.5', label: 'GPT-5.5' },
    { value: 'openai-gpt-5.5-pro', label: 'GPT-5.5 Pro' },
  ],
  // t/1517: the registry's own ollama default; models found live on the user's server come from ollamaModels.ts.
  ollama: [
    { value: 'ollama-gemma4-e4b-it-q4-k-m', label: 'gemma4:e4b-it-q4_K_M (8.0B) Q4_K_M' },
  ],
  // t/3704: seeded from the registry's defaults; the catalog rebuild replaces these at runtime.
  moonshot: [
    { value: 'moonshot-kimi-k3.1-pro', label: 'Kimi K3.1 Pro' },
  ],
  xai: [
    { value: 'xai-grok-4-7', label: 'Grok 4.7' },
  ],
  zai: [
    { value: 'zai-glm-5-3', label: 'GLM 5.3' },
  ],
};

export const DEFAULT_MODELS: Record<AIBackend, AIModel> = {
  gemini: 'gemini-3.5-flash-lite',
  claude: 'claude-sonnet-4-6',
  groq: 'groq-openai-gpt-oss-120b',
  openai: 'openai-gpt-5.5',
  ollama: 'ollama-gemma4-e4b-it-q4-k-m',
  // t/3704: the registry's defaults for the three new backends.
  moonshot: 'moonshot-kimi-k3.1-pro',
  xai: 'xai-grok-4-7',
  zai: 'zai-glm-5-3',
};

const STORAGE_KEY_BACKEND = 'summaryviewer-ai-backend';
const STORAGE_KEY_MODEL = 'summaryviewer-ai-model';

export function getStoredBackend(): AIBackend {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_BACKEND);
    if (stored === 'gemini' || stored === 'claude' || stored === 'groq' || stored === 'openai' || stored === 'ollama' || stored === 'moonshot' || stored === 'xai' || stored === 'zai') return stored;
  } catch { /* telemetry — silent by design */ }
  return 'gemini';
}

export function storeBackend(backend: AIBackend): void {
  try { localStorage.setItem(STORAGE_KEY_BACKEND, backend); } catch { /* telemetry — silent by design */ }
}

/**
 * t/785: every model id the catalog knows. Seeded from the built-ins above, replaced by ai-models.json
 * in initAIModels(). A saved id outside it is retired or unknown and must not reach the API.
 */
export const KNOWN_MODEL_IDS = new Set<string>(
  Object.values(MODELS_BY_BACKEND).flatMap(entries => entries.map(e => e.value)),
);

/** True once initAIModels() has settled (loaded, empty or failed): the catalog is final. */
let catalogSettled = false;

/** t/3880: the catalog's retired-id map, replaced at every catalog load; empty when the field is absent. */
let retiredModelsMap: Record<string, string> = {};

/** t/3880: retired id -> its display name, kept so the note can name the retired model, not just its id. */
let retiredLabels: Map<string, string> = new Map();

const GLOBAL_DEFAULT_MODEL: AIModel = 'gemini-3.5-flash-lite';

/**
 * t/785: pure model resolution, same order as taxonomy-editor's resolveStoredModel (t/3286): a known
 * stored id wins; a saved retired id resolves to the replacement the registry names (t/3872); else the
 * backend's default if it is known; else the global default.
 */
export function resolveStoredModel(
  storedId: string | null,
  backend: AIBackend,
  defaultModels: Record<AIBackend, AIModel>,
  knownIds: { has(id: string): boolean },
  globalDefault: AIModel,
  retiredModels?: Record<string, string>,
): AIModel {
  if (storedId && knownIds.has(storedId)) return storedId;
  // t/3872: a saved retired id resolves to the replacement the registry names, not to the backend default.
  const replacement = storedId ? retiredModels?.[storedId] : undefined;
  if (replacement && knownIds.has(replacement)) return replacement;
  const fallback = defaultModels[backend];
  return knownIds.has(fallback) ? fallback : globalDefault;
}

/**
 * t/1517: a model found live on an Ollama server has the overlay id 'ollama:<host hash>:<name>'. It is in no
 * registry file, and the overlay is in memory, so a saved one is unknown at every start until the first listing has
 * run. It is kept, never swapped for the default: sending an undiscovered overlay id fails closed in main with a clear
 * error, while a silent fallback would answer from a different model than the one the user picked.
 */
export function isOllamaOverlayId(id: string): boolean {
  return id.startsWith('ollama:');
}

const reportedThisSession = new Set<string>();

/**
 * t/785: Fallback-Path Logging for a saved id the registry no longer lists, once per session per id
 * (as taxonomy-editor's reportRetiredModel, t/4030). The saved choice is not rewritten: if the model
 * returns in a later registry refresh, it is used again.
 */
function reportRetiredModel(stored: string, fallback: AIModel): void {
  if (reportedThisSession.has(stored)) return;
  reportedThisSession.add(stored);
  const message = `Saved AI model "${stored}" is not in ai-models.json (retired or unknown); using "${fallback}" instead`;
  getGlobalRecorder()?.record({ type: 'system.error', component: 'ai-models', level: 'warn', message });
  console.warn(`[AI Models] WARN ${message}`);
}

export function getStoredModel(): AIModel {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY_MODEL);
  } catch { /* telemetry — silent by design */ }
  // Before the catalog settles, the built-in list can't judge a registry-only id: return the saved
  // choice provisionally. App re-resolves through here once initAIModels() settles.
  if (!catalogSettled) return stored || DEFAULT_MODELS[getStoredBackend()];
  const known = { has: (id: string) => KNOWN_MODEL_IDS.has(id) || isOllamaOverlayId(id) };
  const model = resolveStoredModel(stored, getStoredBackend(), DEFAULT_MODELS, known, GLOBAL_DEFAULT_MODEL, retiredModelsMap);
  if (stored && model !== stored) reportRetiredModel(stored, model);
  return model;
}

export function storeModel(model: AIModel): void {
  try { localStorage.setItem(STORAGE_KEY_MODEL, model); } catch { /* telemetry — silent by design */ }
}

/** t/3880: the raw saved model id, before resolution — the note names what was saved, not what runs. */
export function getStoredModelId(): string | null {
  try { return localStorage.getItem(STORAGE_KEY_MODEL); } catch { /* telemetry — silent by design */ }
  return null;
}

/**
 * t/3880: the visible note for a saved id the catalog retired and named a replacement for; null when there
 * is nothing honest to say (id still known, no map entry, or the replacement not in the catalog). The store
 * holds it and clears it when the person picks a model themselves (Design, p/426).
 */
export function computeRetiredModelNote(): string | null {
  const stored = getStoredModelId();
  if (!stored) return null;
  const models = (Object.keys(MODELS_BY_BACKEND) as AIBackend[])
    .flatMap(backend => MODELS_BY_BACKEND[backend].map(e => ({ id: e.value, label: e.label, backend })));
  return buildRetiredModelNote(stored, getStoredBackend(), {
    models,
    backends: AI_BACKENDS.map(b => ({ id: b.value, label: b.label })),
    retiredModels: retiredModelsMap,
    retiredLabels: Object.fromEntries(retiredLabels),
    knownIds: KNOWN_MODEL_IDS,
  });
}

interface AIModelsConfig {
  backends: { id: string; label: string }[];
  models: { id: string; apiModelId?: string; label: string; backend: string }[];
  defaults: Record<string, string>;
  /** t/3880: retired id -> replacement id. Absent in catalogs that predate the field. */
  retiredModels?: Record<string, string>;
}

export async function initAIModels(): Promise<void> {
  try {
    await loadAIModelsCatalog();
  } finally {
    catalogSettled = true;
  }
}

/** t/3872/t/3880 (Quality review on #9238): retired ids stay in the catalog file for names and prices,
 * but leave the picker list and the known set; their display names are kept for the note. */
function splitCatalogModels(
  models: { id: string; label: string; backend: string }[],
  retired: Record<string, string>,
): { live: { id: string; label: string; backend: string }[]; labels: Map<string, string> } {
  const live: { id: string; label: string; backend: string }[] = [];
  const labels = new Map<string, string>();
  for (const m of models) {
    if (retired[m.id]) {
      labels.set(m.id, m.label);
      continue;
    }
    live.push(m);
  }
  return { live, labels };
}

async function loadAIModelsCatalog(): Promise<void> {
  try {
    const config = await window.electronAPI.loadAIModels() as AIModelsConfig | null;
    if (!config?.models?.length) return;

    // Rebuild backends
    AI_BACKENDS.length = 0;
    for (const b of config.backends) {
      AI_BACKENDS.push({ value: b.id as AIBackend, label: b.label });
    }

    // Rebuild models by backend
    for (const key of Object.keys(MODELS_BY_BACKEND) as AIBackend[]) {
      MODELS_BY_BACKEND[key] = [];
    }
    // t/3872/t/3880 (Quality review on #9238): retired ids stay in the catalog file for names and prices,
    // but leave the picker list and the known set - otherwise a saved retired id counts as known, is used
    // as-is and never gets a note. Their display names are kept for the note.
    const retired = config.retiredModels ?? {};
    const split = splitCatalogModels(config.models, retired);
    retiredLabels = split.labels;
    for (const m of split.live) {
      const backend = m.backend as AIBackend;
      if (!MODELS_BY_BACKEND[backend]) MODELS_BY_BACKEND[backend] = [];
      MODELS_BY_BACKEND[backend].push({ value: m.id as AIModel, label: m.label });
    }

    // t/785: the registry's full id list is what a saved choice is validated against.
    KNOWN_MODEL_IDS.clear();
    for (const m of split.live) KNOWN_MODEL_IDS.add(m.id);

    // t/3880: the retired-id map the visible note resolves through.
    retiredModelsMap = retired;

    // Update defaults
    for (const [backend, defaultId] of Object.entries(config.defaults)) {
      if (defaultId) DEFAULT_MODELS[backend as AIBackend] = defaultId;
    }

    console.log(`[AI Models] Loaded ${config.models.length} models from ai-models.json`);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'ai-models',
      level: 'warn',
      message: 'Failed to load ai-models.json, using built-in defaults',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    console.warn('[AI Models] Failed to load ai-models.json, using built-in defaults:', err);
  }
}
