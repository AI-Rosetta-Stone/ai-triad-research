// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Pure view logic for the Ollama model picker and the Settings "Test" line (t/1517), per Design's spec
// (docs/ux/remote-ollama.md §1 and §2). No React, no IPC: the states and the exact copy are unit-tested.

import type { OllamaListResult, OllamaUiModel } from '../types/ollama';
import type { AIModelEntry } from './aiModels';

export type OllamaListStatus = 'idle' | 'loading' | 'loaded' | 'empty' | 'error';

/**
 * Host and port out of text that is not a URL the platform parses: everything after the last '@' (so a password containing
 * '/' or '@' is never echoed), with the scheme and any path, query or fragment dropped. Display only (t/1612).
 */
function unparsedHostPort(text: string): string {
  const noScheme = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  return noScheme.slice(noScheme.lastIndexOf('@') + 1).replace(/[/?#].*$/, '');
}

/** `host:port` of a server URL: all that error lines show (never credentials or a path). */
export function hostPort(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch { /* telemetry — silent by design: display-only fallback for a URL that does not parse */
    return unparsedHostPort(baseUrl);
  }
}

/** `scheme://host:port` of a server URL (no credentials, no path), as Design's not-Ollama sentence names it. */
export function origin(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin;
  } catch { /* telemetry — silent by design: display-only fallback for a URL that does not parse */
    return hostPort(baseUrl);
  }
}

/** The Ollama model name inside an overlay id (`ollama:<hash>:<name>`); any other id is returned as it is. */
export function modelNameFromId(id: string): string {
  const m = /^ollama:[0-9a-f]{8}:(.+)$/.exec(id);
  return m ? m[1] : id;
}

const NETWORK_HINT = 'Check the address, that Ollama is running, and that it listens on the network (OLLAMA_HOST=0.0.0.0).';
const REASON_MAX = 120;

/** The short cause out of lib's "Can't reach Ollama at <url>: <cause>" message, or undefined for any other message. */
function unreachableReason(error: string): string | undefined {
  const m = /^Can't reach Ollama at \S+: ([\s\S]*)$/.exec(error);
  if (!m) return undefined;
  const reason = m[1].replace(/\s+/g, ' ').trim();
  return reason.length > REASON_MAX ? `${reason.slice(0, REASON_MAX - 1)}…` : reason;
}

export type Tone = 'muted' | 'success' | 'warning' | 'danger';

/** Design (p/426#8): a server that answers but is not Ollama is named with its scheme, in the Test line and the picker. */
export function notOllamaSentence(baseUrl: string): string {
  return `${origin(baseUrl)} answered, but it doesn't look like Ollama (no model list).`;
}
export interface ResultLine { tone: Tone; text: string }

/** The line under the URL row after Test (Design §1 "Result line"). */
export function describeTestResult(result: OllamaListResult): ResultLine {
  const host = hostPort(result.baseUrl);
  if (result.notOllama) return { tone: 'danger', text: notOllamaSentence(result.baseUrl) };
  if (result.error !== undefined) {
    const reason = unreachableReason(result.error);
    if (reason === undefined) return { tone: 'danger', text: result.error };
    if (/timeout|timed out|aborted/i.test(reason)) return { tone: 'danger', text: `No answer from ${host}.` };
    return { tone: 'danger', text: `Can't reach Ollama at ${host}: ${reason}. ${NETWORK_HINT}` };
  }
  const n = result.models.length;
  if (n === 0) return { tone: 'warning', text: 'Connected, but no models are installed on this server.' };
  return { tone: 'success', text: `Connected: ${n} ${n === 1 ? 'model' : 'models'}.` };
}

export interface PickerOption { value: string; label: string }
export interface PickerView {
  options: PickerOption[];
  /** The select is disabled in every state but Loaded. */
  disabled: boolean;
  /** The state line under the select; `alert` for an error, `status` otherwise. */
  line: { text: string; role: 'status' | 'alert'; tone: 'muted' | 'danger' } | null;
  /** True when the error line offers "Set the server URL". */
  offerSetUrl: boolean;
  /** The value the select should show. */
  value: string;
}

export interface PickerInput {
  status: OllamaListStatus;
  baseUrl: string;
  live: OllamaUiModel[];
  error: string | null;
  /** The server answered, but not with an Ollama model list. */
  notOllama?: boolean;
  /** The registry's own ollama entries (legacy, default URL), shown first when loaded. */
  staticModels: AIModelEntry[];
  /** The saved model. */
  current: string;
}

export function ollamaPickerView(input: PickerInput): PickerView {
  const { status, baseUrl, live, error, notOllama, staticModels, current } = input;
  const host = baseUrl === '' ? 'the Ollama server' : hostPort(baseUrl);
  const none = (label: string, line: PickerView['line'], offerSetUrl = false): PickerView => ({
    options: [{ value: '', label }], disabled: true, line, offerSetUrl, value: '',
  });
  if (status === 'idle' || status === 'loading') return none('Loading models…', { text: `Reading models from ${host}…`, role: 'status', tone: 'muted' });
  if (status === 'error' && notOllama) {
    return none('Not an Ollama server', { text: notOllamaSentence(baseUrl), role: 'alert', tone: 'danger' }, true);
  }
  if (status === 'error') {
    const reason = error === null ? undefined : unreachableReason(error);
    const text = reason !== undefined ? `Can't reach Ollama at ${host}: ${reason}.` : (error ?? `Can't reach Ollama at ${host}.`);
    return none("Ollama isn't reachable", { text, role: 'alert', tone: 'danger' }, true);
  }
  if (status === 'empty') {
    return none('No models installed', { text: `No models on ${host}. Pull one with “ollama pull <name>” on that machine, then refresh.`, role: 'status', tone: 'muted' });
  }
  const options: PickerOption[] = [
    ...staticModels.map((m) => ({ value: m.value, label: m.label })),
    ...[...live].sort((a, b) => a.apiModelId.localeCompare(b.apiModelId)).map((m) => ({ value: m.id, label: m.label })),
  ];
  if (options.some((o) => o.value === current)) return { options, disabled: false, line: null, offerSetUrl: false, value: current };
  // Never leave a stale value selected silently: keep it visible, flagged, and say so.
  return {
    options: [{ value: current, label: `${modelNameFromId(current)} (not on this server)` }, ...options],
    disabled: false,
    line: { text: `That model isn't on ${host}. Pick another.`, role: 'status', tone: 'muted' },
    offerSetUrl: false,
    value: current,
  };
}
