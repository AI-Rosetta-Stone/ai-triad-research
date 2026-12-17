import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RuntimeConfig, ConfigState } from '../../hooks/useRuntimeConfigStore';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SECTIONS, parseIdList } from './RuntimeConfigPanel';

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

let mockIsElectron = false;
vi.mock('@bridge', () => ({
  api: {},
  isElectronMode: () => mockIsElectron,
}));

function makeConfig(overrides?: Partial<RuntimeConfig>): RuntimeConfig {
  return {
    resilience: {
      circuitThreshold: 5, circuitCooldownMs: 30000, retryBaseDelayMs: 1000,
      retryMaxDelayMs: 30000, retryJitterMaxMs: 500, maxRetryAfterMs: 120000,
      throttleWindowSize: 10, throttleBaselineCount: 5, throttleEnterFactor: 2.0,
      throttleExitFactor: 0.5, throttleDelayMs: 1000,
    },
    rateLimiting: { windowMs: 60000, cleanupCutoffMs: 120000 },
    tiers: {
      platform: { requestsPerMinute: 100, tokensPerDay: 1000000, allowedBackends: ['gemini', 'claude', 'groq'] },
      byok: { requestsPerMinute: 60, tokensPerDay: 500000, allowedBackends: ['gemini', 'claude', 'groq'] },
      anonymous: { requestsPerMinute: 10, tokensPerDay: 50000, allowedBackends: ['gemini'] },
      free: { requestsPerMinute: 20, tokensPerDay: 100000, allowedBackends: ['gemini'], pinnedModel: 'gemini-2.0-flash-lite' },
    },
    quotas: { defaultMaxChats: 50, defaultMaxDebates: 10, defaultMaxOpEds: 15, defaultMaxBriefExports: 25 },
    sessions: {
      anonymousTtlMs: 86400000, anonymousMaxSessions: 100, anonymousMaxSizeBytes: 1048576,
      tokenFreshnessThresholdMs: 300000, lockAcquireTimeoutMs: 5000, lockHoldTtlMs: 30000,
      anonOpEdRetentionMs: 3600000, anonOpEdLiveSetLimit: 1, anonOpEdByteCap: 65536, anonOpEdMaxVoices: 1, anonOpEdMaxWords: 400,
      anonDebateCallCeiling: 200, anonDebatesPerDay: 2, anonDebatesPerIpPerDay: 6, anonDebateSaveMaxBytes: 1572864, anonMintPerIpPerHour: 60,
      byokPoolFallbackRpm: 30, dailyTokenPerCallCeilingTokens: 128000, dailyTokenDefaultOutputCapTokens: 8192,
      dailyTokenBytesPerToken: 3, paidFallbackDailyTokens: 1000000,
    },
    analytics: { retentionDays: 90, bufferRequeueLimit: 3, IDLE_TIMEOUT_MS: 60000, MAX_ENGAGED_MS: 300000, ENGAGED_MIN_MS: 5000, MIN_VISIT_MS: 1000, PULSE_THROTTLE_MS: 1000, IDLE_GRACE_MS: 5000, CREDIT_WINDOW_MS: 30000, SUBJECT_DAILY_CEILING_MS: 28800000 },
    flightRecorder: {
      minDumpIntervalMs: 60000, maxDumpsPerWindow: 5, dumpWindowMs: 3600000,
      maxRetainedDumps: 20, maxTotalDumpSizeBytes: 10485760,
    },
    community: { maxPendingPerUser: 5, globalPendingCap: 100 },
    feedback: { defaultPageLimit: 20, maxPageLimit: 100 },
    server: {
      conflictsCacheTtlMs: 300000, gitCloneTimeoutMs: 120000, gitFetchTimeoutMs: 60000,
      gitDefaultTimeoutMs: 30000, gitBufferLimitBytes: 52428800, apiKeyMaskLength: 8,
    },
    cache: { defaultTtlMs: 300000 },
    generation: { opedVoiceTimeoutMs: 360000 },
    pollGate: { enabled: false },
    home: { synthesisDebateId: 'syn-1', featuredDebateIds: ['a1', 'b2'] },
    glossary: { draftPerAdminPerDay: 20, draftDailyUsdCap: 5, draftEstimateInputTokens: 20000, draftEstimateOutputTokens: 2000, linkKinds: false },
    ...overrides,
  };
}

const defaultConfig = makeConfig();

const mockFetch = vi.fn().mockResolvedValue(undefined);
const mockSave = vi.fn().mockResolvedValue(true);
const mockReload = vi.fn().mockResolvedValue(undefined);
const mockResetAll = vi.fn();
const mockSetField = vi.fn();
const mockResetField = vi.fn();

let mockStoreState: {
  serverState: ConfigState | null;
  draft: RuntimeConfig | null;
  loading: boolean;
  saving: boolean;
  saveErrors: string[];
  fetchError: string | null;
};

vi.mock('../../hooks/useRuntimeConfigStore', () => ({
  useRuntimeConfigStore: () => ({
    ...mockStoreState,
    fetch: mockFetch,
    save: mockSave,
    reload: mockReload,
    resetAll: mockResetAll,
    setField: mockSetField,
    resetField: mockResetField,
  }),
  getNestedValue: (obj: unknown, path: string): unknown =>
    path.split('.').reduce<unknown>(
      (cur, key) => (cur != null && typeof cur === 'object') ? (cur as Record<string, unknown>)[key] : undefined,
      obj,
    ),
  countLeafDiffs: () => 0,
}));

import { RuntimeConfigPanel } from './RuntimeConfigPanel';

describe('RuntimeConfigPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsElectron = false;
    mockStoreState = {
      serverState: {
        config: defaultConfig,
        defaults: defaultConfig,
        errors: [],
        fileExists: true,
        lastModified: '2026-06-01T12:00:00Z',
      },
      draft: defaultConfig,
      loading: false,
      saving: false,
      saveErrors: [],
      fetchError: null,
    };
  });

  it('renders web-only message in electron mode', () => {
    mockIsElectron = true;
    render(<RuntimeConfigPanel />);
    expect(screen.getByText('Runtime configuration is only available in web mode.')).toBeInTheDocument();
  });

  it('renders loading state', () => {
    mockStoreState.serverState = null;
    mockStoreState.draft = null;
    mockStoreState.loading = true;
    render(<RuntimeConfigPanel />);
    expect(screen.getByText(/Loading configuration/)).toBeInTheDocument();
  });

  it('renders fetch error state', () => {
    mockStoreState.serverState = null;
    mockStoreState.draft = null;
    mockStoreState.fetchError = 'Connection refused';
    render(<RuntimeConfigPanel />);
    expect(screen.getByText('Connection refused')).toBeInTheDocument();
  });

  it('renders config sections when loaded', () => {
    render(<RuntimeConfigPanel />);
    expect(screen.getByText('Resilience')).toBeInTheDocument();
    expect(screen.getByText('Rate Limiting')).toBeInTheDocument();
    expect(screen.getByText('Quotas')).toBeInTheDocument();
    expect(screen.getByText('Sessions')).toBeInTheDocument();
    expect(screen.getByText('Tiers')).toBeInTheDocument();
  });

  it('renders toolbar buttons', () => {
    render(<RuntimeConfigPanel />);
    expect(screen.getByText('Save')).toBeInTheDocument();
    expect(screen.getByText(/Reload/)).toBeInTheDocument();
    expect(screen.getByText('Reset')).toBeInTheDocument();
  });

  it('disables Save when not dirty', () => {
    render(<RuntimeConfigPanel />);
    expect(screen.getByText('Save')).toBeDisabled();
  });

  it('calls fetch on mount', () => {
    render(<RuntimeConfigPanel />);
    expect(mockFetch).toHaveBeenCalled();
  });

  it('renders save errors when present', () => {
    mockStoreState.saveErrors = ['Validation failed: circuitThreshold must be positive'];
    render(<RuntimeConfigPanel />);
    expect(screen.getByText(/Save failed/)).toBeInTheDocument();
    expect(screen.getByText(/circuitThreshold must be positive/)).toBeInTheDocument();
  });

  it('renders file info when config exists on disk', () => {
    render(<RuntimeConfigPanel />);
    expect(screen.getByText(/Last modified/)).toBeInTheDocument();
  });

  it('renders no-file message when config does not exist on disk', () => {
    mockStoreState.serverState!.fileExists = false;
    render(<RuntimeConfigPanel />);
    expect(screen.getByText(/No config file on disk/)).toBeInTheDocument();
  });

  it('toggles modified-only filter', async () => {
    const user = userEvent.setup();
    render(<RuntimeConfigPanel />);
    const checkbox = screen.getByLabelText(/Modified only/);
    await user.click(checkbox);
    expect(checkbox).toBeChecked();
  });

  // ── t/4371: Poll Gate toggle ──

  it('renders the Poll Gate section with its help text', () => {
    render(<RuntimeConfigPanel />);
    expect(screen.getByText('Poll Gate')).toBeInTheDocument();
    expect(screen.getByText(/Stop background polling in hidden or idle tabs/)).toBeInTheDocument();
  });

  it('round-trips pollGate.enabled through a checkbox', async () => {
    const user = userEvent.setup();
    render(<RuntimeConfigPanel />);
    const label = screen.getByText('Enabled');
    const checkbox = label.closest('.rc-field')!.querySelector('input[type="checkbox"]')!;
    expect(checkbox).not.toBeChecked();

    await user.click(checkbox);

    expect(mockSetField).toHaveBeenCalledWith('pollGate.enabled', true);
  });
});

describe('RuntimeConfigPanel glossary section (t/1755)', () => {
  it('renders the Glossary section with the term-link checkbox, off by default, and round-trips it', async () => {
    const user = userEvent.setup();
    render(<RuntimeConfigPanel />);
    expect(screen.getByText('Glossary')).toBeInTheDocument();
    expect(screen.getByText(/off hides those link kinds again/)).toBeInTheDocument();
    const label = screen.getByText('Link terms to organizations / vocabulary / lineage');
    const checkbox = label.closest('.rc-field')!.querySelector('input[type="checkbox"]')!;
    expect(checkbox).not.toBeChecked();
    await user.click(checkbox);
    expect(mockSetField).toHaveBeenCalledWith('glossary.linkKinds', true);
  });

  it('shows the four draft limits as numeric inputs', () => {
    render(<RuntimeConfigPanel />);
    for (const label of ['Drafts per Admin per Day', 'Draft Daily Spend Cap (USD)', 'Draft Estimate Input', 'Draft Estimate Output']) {
      expect(screen.getByText(label).closest('.rc-field')!.querySelector('input[type="number"]')).not.toBeNull();
    }
  });
});

describe('RuntimeConfigPanel home section (t/1507)', () => {
  beforeEach(() => { mockSetField.mockClear(); });

  it('shows the synthesis id and one featured id per line', () => {
    render(<RuntimeConfigPanel />);
    expect(screen.getByText('Home page')).toBeInTheDocument();
    const syn = screen.getByText('Synthesis Debate ID').closest('.rc-field')!.querySelector('input')!;
    expect(syn).toHaveValue('syn-1');
    const pool = screen.getByText(/Featured Debate Pool/).closest('.rc-field')!.querySelector('textarea')!;
    expect(pool).toHaveValue(['a1', 'b2'].join(String.fromCharCode(10)));
  });

  it('writes the synthesis id as a string', async () => {
    const user = userEvent.setup();
    render(<RuntimeConfigPanel />);
    const syn = screen.getByText('Synthesis Debate ID').closest('.rc-field')!.querySelector('input')!;
    await user.type(syn, 'x');
    expect(mockSetField).toHaveBeenLastCalledWith('home.synthesisDebateId', 'syn-1x');
  });

  it('writes the pool as a list, splitting on newlines, commas and spaces', async () => {
    const user = userEvent.setup();
    render(<RuntimeConfigPanel />);
    const pool = screen.getByText(/Featured Debate Pool/).closest('.rc-field')!.querySelector('textarea')!;
    await user.type(pool, ', c3  d4');
    expect(mockSetField).toHaveBeenLastCalledWith('home.featuredDebateIds', ['a1', 'b2', 'c3', 'd4']);
  });

  it('parseIdList drops blanks', () => {
    expect(parseIdList(['a', '', ' b,,c '].join(String.fromCharCode(10)))).toEqual(['a', 'b', 'c']);
    expect(parseIdList('')).toEqual([]);
  });
});

describe('RuntimeConfigPanel field coverage (t/1001)', () => {
  // Sections the panel renders in a bespoke way or not at all; every other server section must be fully listed.
  // 'glossary' (t/1529, the glossary draft cap) is config-only for now: showing it in the panel is a UI change for later, Design's call (TL p/10#815).
  // 'roundTitles' (t/2293, 20 per user per day, $1.00 per day) is config-only for now, the same way: a panel section is a UI change for later, Design's call (TL ruling needed).
  // 'leadImageQuery' (t/2364, the PI's D-188 $0.50 a day ceiling, 20 calls per user per day) is config-only for now: server-validated, so no panel row yet; a row is Design's call.
  const NOT_FIELD_LISTED = new Set(['_meta', 'tiers', 'debate', 'roundTitles', 'leadImageQuery']);

  // The server's RuntimeConfig interface, read as TEXT (not imported: the dependency boundary keeps the renderer
  // from importing src/server, t/3981). Each top-level `section: {` block lists its keys at four-space indent.
  function serverSectionKeys(): Record<string, string[]> {
    const src = readFileSync(resolve(__dirname, '../../../server/runtimeConfig.ts'), 'utf8').replace(/\r\n/g, '\n');
    const start = src.indexOf('export interface RuntimeConfig {');
    const body = src.slice(start, src.indexOf('\n}\n', start));
    const out: Record<string, string[]> = {};
    let section: string | null = null;
    for (const line of body.split('\n')) {
      const open = /^ {2}(\w+): \{$/.exec(line);
      if (open) { section = open[1]; out[section] = []; continue; }
      if (/^ {2}\};?$/.test(line)) { section = null; continue; }
      const key = /^ {4}(\w+)\??: /.exec(line);
      if (section && key) out[section].push(key[1]);
    }
    return out;
  }

  it('reads the server interface (guards the parser itself)', () => {
    const keys = serverSectionKeys();
    expect(keys.sessions).toContain('anonymousTtlMs');
    expect(keys.sessions).toContain('anonDebateSaveMaxBytes');
    expect(keys.quotas).toContain('defaultMaxChats');
  });

  it('lists every key the server reads in each section the panel shows, so an admin can set it', () => {
    const server = serverSectionKeys();
    const missing: string[] = [];
    for (const section of SECTIONS) {
      const listed = new Set(section.fields.map(f => f.key));
      for (const key of server[section.key] ?? []) {
        if (!listed.has(key)) missing.push(`${section.key}.${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every server section is either shown by the panel or deliberately excluded', () => {
    const shown = new Set(SECTIONS.map(s => s.key));
    const unaccounted = Object.keys(serverSectionKeys()).filter(k => !shown.has(k) && !NOT_FIELD_LISTED.has(k));
    expect(unaccounted).toEqual([]);
  });

  it('puts the anonymous-debate limits on the Sessions section', () => {
    const sessions = SECTIONS.find(s => s.key === 'sessions')!.fields.map(f => f.key);
    expect(sessions).toEqual(expect.arrayContaining(['anonDebatesPerDay', 'anonDebateCallCeiling', 'anonDebateSaveMaxBytes']));
  });
});

describe('RuntimeConfigPanel id-list details (t/1504, Quality survivors from #6217)', () => {
  const poolField = () => screen.getByText(/Featured Debate Pool/).closest('.rc-field') as HTMLElement;
  const withIds = (ids: string[]) => ({ ...defaultConfig, home: { ...defaultConfig.home, featuredDebateIds: ids } });
  const NL = String.fromCharCode(10);
  beforeEach(() => { mockStoreState = { ...mockStoreState, draft: defaultConfig, serverState: { ...mockStoreState.serverState!, defaults: defaultConfig } }; });

  it('shows the count against the 50-id limit and sizes the textarea from the list (3 to 10 rows)', () => {
    const { unmount } = render(<RuntimeConfigPanel />);
    expect(poolField()).toHaveTextContent('2 / 50');
    expect(poolField().querySelector('textarea')).toHaveAttribute('rows', '3');
    unmount();
    mockStoreState = { ...mockStoreState, draft: withIds(Array.from({ length: 6 }, (_, i) => `i${i}`)) };
    const big = render(<RuntimeConfigPanel />);
    expect(poolField()).toHaveTextContent('6 / 50');
    expect(poolField().querySelector('textarea')).toHaveAttribute('rows', '7');
    big.unmount();
    mockStoreState = { ...mockStoreState, draft: withIds(Array.from({ length: 30 }, (_, i) => `i${i}`)) };
    render(<RuntimeConfigPanel />);
    expect(poolField().querySelector('textarea')).toHaveAttribute('rows', '10');
  });

  it('a modified pool shows the default as a count of ids, not the id text', () => {
    mockStoreState = { ...mockStoreState, serverState: { ...mockStoreState.serverState!, defaults: withIds(['d1', 'd2', 'd3']) } };
    render(<RuntimeConfigPanel />);
    expect(poolField()).toHaveTextContent('(default: 3 ids)');
  });

  it('when the draft changes from outside (reset or revert), the textarea shows the new list', () => {
    const { rerender } = render(<RuntimeConfigPanel />);
    expect(poolField().querySelector('textarea')).toHaveValue(['a1', 'b2'].join(NL));
    mockStoreState = { ...mockStoreState, draft: withIds(['z9']) };
    rerender(<RuntimeConfigPanel />);
    expect(poolField().querySelector('textarea')).toHaveValue('z9');
  });

  it('a trailing newline typed by the user survives (the text is not re-synced to the parsed list)', async () => {
    const user = userEvent.setup();
    render(<RuntimeConfigPanel />);
    const ta = poolField().querySelector('textarea')!;
    await user.type(ta, '{Enter}');
    expect(ta).toHaveValue(['a1', 'b2'].join(NL) + NL);
  });
});
