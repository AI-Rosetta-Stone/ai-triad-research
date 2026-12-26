// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3192: what the command's process is given: PowerShell by absolute path, a short list of system variables, and only
// the keys of the models the command's own plan names (Security, t/3192#4).

import fs from 'fs';
import path from 'path';
import type { ModelRegistry } from '../../../../lib/ai-client/registry.js';
import type { ApiKeyBackend } from '../../../../lib/ai-client/types.js';

type Env = Record<string, string | undefined>;

/** System variables a PowerShell session needs. Nothing else is inherited: no key, no token, no proxy address. */
const PASSED = [
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'OS', 'USERNAME', 'USER', 'LANG', 'LC_ALL',
  // Folder paths, not secrets: the commands must read the same data and sources as the app (chosenTopic.ts sets the first).
  'AI_TRIAD_DATA_ROOT', 'AI_TRIAD_SOURCES_ROOT',
];

export function baseEnv(source: Env = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) if (value !== undefined && PASSED.includes(name.toUpperCase())) out[name] = value;
  return out;
}

/** The one place a backend's key may go. A backend not listed here gets no run. `ollama` takes no key. */
const KEY_VARIABLE: Record<string, string | null> = {
  gemini: 'GEMINI_API_KEY', claude: 'ANTHROPIC_API_KEY', groq: 'GROQ_API_KEY', openai: 'OPENAI_API_KEY', azure: 'AZURE_OPENAI_API_KEY',
  zai: 'ZAI_API_KEY', moonshot: 'MOONSHOT_API_KEY', xai: 'XAI_API_KEY', deepseek: 'DEEPSEEK_API_KEY', ollama: null,
};
/** Not secrets: where a backend's server is. */
const ADDRESS_VARIABLE: Record<string, string> = { azure: 'AZURE_OPENAI_ENDPOINT', ollama: 'OLLAMA_HOST' };

export type Keys =
  | { ok: true; env: Record<string, string>; secrets: string[] }
  | { ok: false; code: 'NoKey' | 'InvalidInput'; problem: string };

export interface KeyDeps {
  /** The app's own ai-models.json, never a copy from a pack: it says where a key is sent. */
  registry: () => ModelRegistry | null;
  loadKey: (backend: ApiKeyBackend) => string | null;
  source?: Env;
}

export function keysForModels(models: string[], deps: KeyDeps): Keys {
  const registry = deps.registry();
  const env: Record<string, string> = {};
  const secrets: string[] = [];
  for (const id of new Set(models)) {
    const backend = registry?.models.find((m) => m.id === id)?.backend;
    if (!backend || !Object.hasOwn(KEY_VARIABLE, backend)) {
      return { ok: false, code: 'InvalidInput', problem: `This step asks for a model the app does not know ('${id.slice(0, 80)}').` };
    }
    const address = ADDRESS_VARIABLE[backend];
    const where = address ? (deps.source ?? process.env)[address] : undefined;
    if (address && where) env[address] = where;
    const variable = KEY_VARIABLE[backend];
    if (!variable) continue;
    const key = deps.loadKey(backend as ApiKeyBackend);
    if (!key) return { ok: false, code: 'NoKey', problem: `There is no API key for ${backend}, which this step uses.` };
    env[variable] = key;
    secrets.push(key);
  }
  return { ok: true, env, secrets };
}

/**
 * A Microsoft Store install is an app alias, which runs but which `existsSync` denies: following it is refused (EACCES).
 * So an entry that is there counts, unless it is a link to something that is gone.
 */
function isAlias(full: string): boolean {
  try {
    fs.lstatSync(full);
  } catch {
    return false; /* telemetry — silent by design: nothing is there, and the next folder is tried */
  }
  try {
    fs.statSync(full);
    return true;
  } catch (err) {
    /* telemetry — silent by design: the code is the answer */
    return !['ENOENT', 'ELOOP'].includes((err as NodeJS.ErrnoException).code ?? '');
  }
}

/** PowerShell 7 by absolute path: the usual install folder first, then absolute PATH entries. */
export function findPwsh(source: Env = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const name = platform === 'win32' ? 'pwsh.exe' : 'pwsh';
  const installed = platform === 'win32' && source.ProgramFiles ? [path.join(source.ProgramFiles, 'PowerShell', '7')] : [];
  const onPath = (source.PATH ?? source.Path ?? '').split(path.delimiter);
  for (const dir of [...installed, ...onPath]) {
    if (!path.isAbsolute(dir)) continue;
    const full = path.join(dir, name);
    if (fs.existsSync(full) || (platform === 'win32' && isAlias(full))) return full;
  }
  return null;
}
