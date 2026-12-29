import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    hasApiKey: vi.fn().mockResolvedValue(false),
    addApiKey: vi.fn().mockResolvedValue({ count: 1 }),
    getApiKeys: vi.fn().mockResolvedValue([]),
    removeApiKey: vi.fn().mockResolvedValue(undefined),
    deleteAllApiKeys: vi.fn().mockResolvedValue(undefined),
    refreshAIModels: vi.fn().mockResolvedValue({ gemini: { ok: true, count: 3 }, claude: { ok: true, count: 2 }, groq: { ok: true, count: 1 }, openai: { ok: true, count: 1 }, deepseek: { ok: true, count: 1 }, ollama: { ok: true, count: 0 }, totalModels: 8 }),
    openExternal: vi.fn(),
    verifyStoredKeys: vi.fn(),
    getAvailableBackends: vi.fn().mockResolvedValue([
      { id: 'gemini', available: true },
      { id: 'claude', available: true },
      { id: 'groq', available: true },
    ]),
  },
}));

let mockIsElectron = true;
vi.mock('@bridge', () => ({ api: mockApi, isElectronMode: () => mockIsElectron }));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

let mockDescMode: 'formal' | 'plain' = 'plain';
const mockSetDescMode = vi.fn();
vi.mock('../shared/DescriptionToggle', () => ({
  useDescriptionMode: () => [mockDescMode, mockSetDescMode] as const,
}));

const mockSetColorScheme = vi.fn();
const mockSetAIBackend = vi.fn();
const mockSetGeminiModel = vi.fn();
const mockSetPaneSpacing = vi.fn();

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: () => ({
    colorScheme: 'harvard' as const,
    setColorScheme: mockSetColorScheme,
    paneSpacing: 'normal' as const,
    setPaneSpacing: mockSetPaneSpacing,
    aiBackend: 'gemini' as const,
    setAIBackend: mockSetAIBackend,
    geminiModel: 'gemini-3.5-flash-lite-preview' as const,
    setGeminiModel: mockSetGeminiModel,
  }),
  AI_BACKENDS: [
    { value: 'gemini', label: 'Google Gemini' },
    { value: 'claude', label: 'Anthropic Claude' },
    { value: 'groq', label: 'Groq' },
    { value: 'openai', label: 'OpenAI' },
    { value: 'deepseek', label: 'DeepSeek' },
    { value: 'ollama', label: 'Ollama' },
    { value: 'azure', label: 'Azure OpenAI' },
    { value: 'moonshot', label: 'Moonshot' },
  ],
  MODELS_BY_BACKEND: {
    gemini: [
      { value: 'gemini-3.5-flash-lite-preview', label: '3.1 Flash Lite Preview' },
      { value: 'gemini-3-flash-preview', label: '3 Flash Preview' },
    ],
    claude: [{ value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' }],
    groq: [{ value: 'llama-3.3-70b-versatile', label: 'LLaMA 3.3 70B' }],
    openai: [{ value: 'gpt-4o', label: 'GPT-4o' }],
    deepseek: [{ value: 'deepseek-chat', label: 'DeepSeek Chat' }],
    ollama: [{ value: 'llama3', label: 'LLaMA 3' }],
    azure: [{ value: 'gpt-4o-azure', label: 'GPT-4o (Azure)' }],
    moonshot: [{ value: 'kimi-k2', label: 'Kimi K2' }],
  },
  initAIModels: vi.fn().mockResolvedValue(undefined),
}));

import { SettingsDialog, verifyFailureLine } from './SettingsDialog';

describe('SettingsDialog', () => {
  const onClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockDescMode = 'plain';
    mockIsElectron = true;
    useSettingsDialog.setState({ isOpen: false, requestedSection: null });
  });

  it('renders with heading and all setting sections', async () => {
    const user = userEvent.setup();
    render(<SettingsDialog onClose={onClose} />);
    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByText('AI provider')).toBeInTheDocument();
    expect(screen.getByText('Model')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Appearance' }));
    expect(screen.getByText('Theme')).toBeInTheDocument();
    expect(screen.getByText('Pane 2 Item Spacing')).toBeInTheDocument();
    expect(screen.getByText('Description Display')).toBeInTheDocument();
  });

  it('renders backend options in the AI provider select', () => {
    render(<SettingsDialog onClose={onClose} />);
    const backendSelect = screen.getAllByRole('combobox')[0];
    const options = Array.from(backendSelect.querySelectorAll('option'));
    expect(options.map(o => o.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Google Gemini'),
        expect.stringContaining('Anthropic Claude'),
      ]),
    );
  });

  it('renders theme options', async () => {
    const user = userEvent.setup();
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByRole('tab', { name: 'Appearance' }));
    expect(screen.getByText('Light')).toBeInTheDocument();
    expect(screen.getByText('Dark')).toBeInTheDocument();
    expect(screen.getByText('Harvard')).toBeInTheDocument();
  });

  it('calls onClose when Close button is clicked', async () => {
    const user = userEvent.setup();
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('calls onClose when clicking the overlay', async () => {
    const user = userEvent.setup();
    const { container } = render(<SettingsDialog onClose={onClose} />);
    const overlay = container.querySelector('.dialog-overlay')!;
    await user.click(overlay);
    expect(onClose).toHaveBeenCalled();
  });

  it('changes theme when a new option is selected', async () => {
    const user = userEvent.setup();
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByRole('tab', { name: 'Appearance' }));
    const themeSelect = screen.getAllByRole('combobox').find(s =>
      Array.from(s.querySelectorAll('option')).some(o => o.textContent === 'Dark'),
    )!;
    await user.selectOptions(themeSelect, 'dark');
    expect(mockSetColorScheme).toHaveBeenCalledWith('dark');
  });

  it('renders description mode radio buttons with correct selection', async () => {
    const user = userEvent.setup();
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByRole('tab', { name: 'Appearance' }));
    const plainRadio = screen.getByRole('radio', { name: 'Plain' });
    const formalRadio = screen.getByRole('radio', { name: 'Formal' });
    expect(plainRadio).toBeChecked();
    expect(formalRadio).not.toBeChecked();
  });

  it('saves API key and shows success message', async () => {
    const user = userEvent.setup();
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByRole('tab', { name: 'API Keys' }));
    const keyInput = screen.getByPlaceholderText('AIza...');
    await user.type(keyInput, 'AIzaSyTestKey');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(mockApi.addApiKey).toHaveBeenCalledWith('AIzaSyTestKey', 'gemini');
    expect(await screen.findByText(/key saved/i)).toBeInTheDocument();
  });

  it('de-conflates the 3 backend states — has-key plain, no-key selectable BYOK, tier-restricted honest (t/2036)', async () => {
    mockApi.getAvailableBackends.mockResolvedValueOnce([
      { id: 'gemini', available: true },                            // #1 has key + tier-ok
      { id: 'moonshot', available: false, reason: 'no_key' },       // #2 BYOK-permitted, no key
      { id: 'azure', available: false, reason: 'tier_restricted' }, // #3 tier forbids BYOK
    ]);
    render(<SettingsDialog onClose={onClose} />);
    const backendSelect = screen.getAllByRole('combobox')[0];
    // #3 — restricted + honest label, and (the bug) NOT disabled-away as "(not on your tier)"
    const azure = await within(backendSelect).findByRole('option', { name: 'Azure OpenAI (sign in to use)' });
    expect(azure).toBeDisabled();
    // #2 — the key regression: a keyless BYOK-permitted backend stays SELECTABLE
    const moonshot = within(backendSelect).getByRole('option', { name: 'Moonshot (bring your own key)' });
    expect(moonshot).not.toBeDisabled();
    // #1 — plain, no suffix
    const gemini = within(backendSelect).getByRole('option', { name: 'Google Gemini' });
    expect(gemini).not.toBeDisabled();
  });

  const cleanBackends = {
    gemini: { ok: true, count: 3 }, claude: { ok: true, count: 2 }, groq: { ok: true, count: 1 },
    openai: { ok: true, count: 1 }, deepseek: { ok: true, count: 1 }, ollama: { ok: true, count: 0 },
  };

  it('says what happened for every service in plain words (t/3683)', async () => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8, written: false, coerced: true,
      openai: { ok: false, count: 0, error: '\n  Goal:     Discover available OpenAI models\n  Error:    OpenAI models API returned HTTP 401: bad key\n  Location: x\n  Resolve:\n  1. y' },
      moonshot: { ok: false, count: 0, error: 'No API key configured' },
      xai: { ok: true, count: 4 },
      zai: { ok: false, count: 3, error: 'Z.AI offers no model list: its entries are manually curated and stay as they are' },
    });
    const { container } = render(<SettingsDialog onClose={onClose} />);
    await user.click(await screen.findByRole('button', { name: /refresh models/i }));
    expect(await screen.findByText('OpenAI models API returned HTTP 401: bad key')).toBeInTheDocument();
    expect(screen.queryByText(/Goal:/)).not.toBeInTheDocument();
    expect(screen.getByText('4 models')).toBeInTheDocument();
    expect(screen.getByText('No API key configured')).toBeInTheDocument();
    expect(screen.getByText(/Z\.AI offers no model list/)).toBeInTheDocument();
    // Only the real failure is warned about.
    expect(screen.getAllByText(/could not be checked/)).toHaveLength(1);
    expect(container.ownerDocument.querySelectorAll('.settings-refresh-warn')).toHaveLength(1);
  });

  it('surfaces a refused write as a warning, not a green save (t/2041)', async () => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8,
      written: false, configWarning: 'claude default "x" has no fallbackChain',
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));
    expect(await screen.findByText(/refused the write/i)).toBeInTheDocument();
    expect(screen.getByText(/no fallbackChain/)).toBeInTheDocument();
    expect(screen.getByText(/ai-models\.json unchanged/i)).toBeInTheDocument();
    expect(screen.queryByText(/saved to ai-models\.json/i)).not.toBeInTheDocument();
  });

  it('shows a non-fatal repair note on a written success (t/2041)', async () => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8,
      written: true, configWarning: 'pruned 1 dangling fallback target',
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));
    expect(await screen.findByText(/Repaired before saving/i)).toBeInTheDocument();
    expect(screen.getByText(/saved to ai-models\.json/i)).toBeInTheDocument();
    expect(screen.queryByText(/refused the write/i)).not.toBeInTheDocument();
  });

  it('shows normal success with no warning on a clean refresh (t/2041)', async () => {
    const user = userEvent.setup();
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));
    expect(await screen.findByText(/saved to ai-models\.json/i)).toBeInTheDocument();
    expect(screen.queryByText(/refused the write/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Repaired before saving/i)).not.toBeInTheDocument();
  });

  // ── t/4163: refresh proposal review + accept ──────────────────────────────

  const proposal = {
    catalogFingerprint: 'sha256:fingerprint-1',
    hash: 'sha256:hash-1',
    changes: [
      { slot: 'defaults.gemini', from: 'gemini-2.5-flash', to: 'gemini-3.0-flash', family: 'gemini-flash', reason: 'vendor-absent' as const },
    ],
  };

  // ── t/3004: the preview of added, removed and relabelled models ───────────
  const ref = (n: number, extra: Record<string, unknown> = {}) => ({ backend: 'gemini', id: 'm' + n, apiModelId: 'api-' + n, label: 'Model ' + n, ...extra });
  const seven = (from: number) => Array.from({ length: 7 }, (_, i) => from + i);
  const none = { added: [], removed: [], relabelled: [], retargeted: [], keptNotOnThisMachine: [] };
  const additive = { catalogFingerprint: 'f', hash: 'h', changes: [], addedIds: [], removedIds: [] };
  const dryRun = async (modelChanges: unknown) => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({ ...cleanBackends, totalModels: 133, written: false, coerced: true, proposal: additive, modelChanges });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));
    return user;
  };

  it('7 added and 7 removed: both lists, the true counts, never the registry total as new models (t/3004)', async () => {
    await dryRun({ ...none, added: seven(1).map(n => ref(n)), removed: seven(20).map(n => ref(n, { reason: 'delisted' })) });
    expect(await screen.findByText('7 models will be added, 7 removed')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('heading', { name: 'Removed (7)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Added (7)' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Model changes' })).toHaveAttribute('tabindex', '0');
    expect(screen.getAllByText('no longer listed by the provider')).toHaveLength(7);
    expect(screen.queryByText(/133 new/)).not.toBeInTheDocument();
    expect(screen.getByText('Accept proposal')).toBeInTheDocument();
  });

  it('a removal-only refresh is shown, with the replacement as the reason (t/3004)', async () => {
    await dryRun({ ...none, removed: [ref(1, { reason: 'superseded', supersededBy: 'api-9' })] });
    expect(await screen.findByText('1 model will be removed')).toBeInTheDocument();
    expect(screen.getByText('replaced by api-9')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Added/ })).not.toBeInTheDocument();
  });

  it('a kept name that would call a different model is listed and needs Accept (t/3005)', async () => {
    await dryRun({ ...none, retargeted: [{ backend: 'gemini', id: 'm1', label: 'Model 1', from: 'api-old', to: 'api-new' }] });
    expect(await screen.findByText('1 model name will point to a different model')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Same name, different model (1)' })).toBeInTheDocument();
    expect(screen.getByText('Accept proposal')).toBeInTheDocument();
  });

  const pruned = [{ chain: 'gemini-3.5-flash', removed: ['m2'] }];
  const also = 'Accepting also changes these fallback chains: gemini-3.5-flash (m2 removed)';
  const slotChange = { slot: 'defaults.gemini', from: 'a', to: 'b', family: 'f', reason: 'vendor-absent' as const };
  it.each([
    ['a clean dry run', { coerced: true, proposal: additive }],
    ['proposal-required', { coerced: true, refusal: { reason: 'proposal-required', proposal: { ...additive, changes: [slotChange] } } }],
    ['proposal-changed', { refusal: { reason: 'proposal-changed', accepted: additive, recomputed: additive, diff: { added: [], removed: [], changed: [] } } }],
  ])('%s: the fallback-chain entries an accept drops are shown above Accept (t/3004)', async (_name, extra) => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({ ...cleanBackends, totalModels: 133, written: false, modelChanges: { ...none, removed: [ref(1, { reason: 'delisted' })] }, prunedChains: pruned, ...extra });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));
    const line = await screen.findByText(also);
    expect(line.compareDocumentPosition(screen.getByText('Accept proposal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('no changes: says so and offers no Accept (t/3004)', async () => {
    await dryRun(none);
    expect(await screen.findByText('Checked: no changes. 133 models.')).toBeInTheDocument();
    expect(screen.queryByText('Accept proposal')).not.toBeInTheDocument();
  });

  it('keeps the typed name and reason when the proposal changed, and after Accept says what was saved (t/3004)', async () => {
    const changes = { ...none, added: [ref(1)] };
    const user = await dryRun(changes);
    await user.type(await screen.findByPlaceholderText('Your name'), 'A Person');
    await user.type(screen.getByPlaceholderText('Why this change is correct'), 'because');
    mockApi.refreshAIModels.mockResolvedValueOnce({ ...cleanBackends, totalModels: 133, written: false, modelChanges: { ...none, added: [ref(2)] },
      refusal: { reason: 'proposal-changed', accepted: additive, recomputed: additive, diff: { added: [], removed: [], changed: [] } } });
    await user.click(screen.getByText('Accept proposal'));
    expect(await screen.findByText('proposal-changed')).toBeInTheDocument();
    expect(screen.getByText('api-2')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Your name')).toHaveValue('A Person');
    expect(screen.getByPlaceholderText('Why this change is correct')).toHaveValue('because');
    mockApi.refreshAIModels.mockResolvedValueOnce({ ...cleanBackends, totalModels: 134, written: true, modelChanges: { ...none, added: [ref(2)] } });
    await user.click(screen.getByText('Accept proposal'));
    expect(await screen.findByText('Saved: 1 added. 134 models.')).toBeInTheDocument();
  });

  it('proposal-required: shows the proposed change and Accept sends the exact proposal, typed name and reason (t/4163)', async () => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8, written: false,
      refusal: { reason: 'proposal-required', proposal },
      pinnedCandidates: [{ slots: ['defaults.claude'], pinned: 'claude-4-0', newerInFamily: 'claude-4-5' }],
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));

    expect(await screen.findByText('proposal-required')).toBeInTheDocument();
    expect(screen.getByText('defaults.gemini')).toBeInTheDocument();
    expect(screen.getByText('gemini-2.5-flash')).toBeInTheDocument();
    expect(screen.getByText('gemini-3.0-flash')).toBeInTheDocument();
    // pinnedCandidates are informational regardless of reason
    expect(screen.getByText(/claude-4-0/)).toBeInTheDocument();
    expect(screen.getByText(/claude-4-5/)).toBeInTheDocument();

    mockApi.refreshAIModels.mockResolvedValueOnce({ ...cleanBackends, totalModels: 8, written: true });
    await user.type(screen.getByPlaceholderText('Your name'), 'Jeffrey Snover');
    await user.type(screen.getByPlaceholderText('Why this change is correct'), 'Vendor retired the old id');
    await user.click(screen.getByText('Accept proposal'));

    expect(mockApi.refreshAIModels).toHaveBeenLastCalledWith({
      accept: { proposal, approvedBy: 'Jeffrey Snover', reason: 'Vendor retired the old id' },
    });
    expect(await screen.findByText(/saved to ai-models\.json/i)).toBeInTheDocument();
  });

  it('Accept refuses an empty reason client-side, without calling the API (t/4163)', async () => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8, written: false,
      refusal: { reason: 'proposal-required', proposal },
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));
    await screen.findByText('proposal-required');

    await user.type(screen.getByPlaceholderText('Your name'), 'Jeffrey Snover');
    // No reason typed.
    const callsBefore = mockApi.refreshAIModels.mock.calls.length;
    await user.click(screen.getByText('Accept proposal'));

    expect(screen.getByText(/name and a reason are required/i)).toBeInTheDocument();
    expect(mockApi.refreshAIModels.mock.calls.length).toBe(callsBefore);
  });

  it('proposal-changed: shows the diff and the recomputed proposal for re-review (t/4163)', async () => {
    const user = userEvent.setup();
    const recomputed = { ...proposal, hash: 'sha256:hash-2', changes: [{ ...proposal.changes[0], to: 'gemini-3.0-flash-lite' }] };
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8, written: false,
      refusal: {
        reason: 'proposal-changed', accepted: proposal, recomputed,
        diff: { added: [], removed: [], changed: [{ slot: 'defaults.gemini', accepted: proposal.changes[0], recomputed: recomputed.changes[0] }] },
      },
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));

    expect(await screen.findByText('proposal-changed')).toBeInTheDocument();
    expect(screen.getByText(/New proposal for re-review/)).toBeInTheDocument();
    expect(screen.getByText('gemini-3.0-flash-lite')).toBeInTheDocument();
    // Accept is offered against the recomputed proposal, not the stale accepted one.
    expect(screen.getByText('Accept proposal')).toBeInTheDocument();
  });

  it('needs-human: explains the unresolved slot and offers no Accept (t/4163)', async () => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8, written: false,
      refusal: {
        reason: 'needs-human',
        proposal: { ...proposal, changes: [{ slot: 'defaults.claude', from: 'claude-3-0', to: null, reason: 'vendor-absent' as const }] },
        unresolved: ['defaults.claude'],
      },
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));

    expect(await screen.findByText('needs-human')).toBeInTheDocument();
    expect(screen.getByText(/manual choice/i)).toBeInTheDocument();
    expect(screen.queryByText('Accept proposal')).not.toBeInTheDocument();
  });

  it('suspected-partial-catalog: explains the per-backend counts and offers no Accept or proposal table (t/4163)', async () => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8, written: false,
      refusal: { reason: 'suspected-partial-catalog', backends: [{ backend: 'gemini', registered: 10, vendorListed: 2, wouldDrop: 8 }] },
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));

    expect(await screen.findByText('suspected-partial-catalog')).toBeInTheDocument();
    expect(screen.getByText(/lists 2 of 10 registered/)).toBeInTheDocument();
    expect(screen.queryByText('Accept proposal')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('invalid: explains the dangling refs and offers no Accept (t/4163)', async () => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8, written: false,
      refusal: { reason: 'invalid', dangling: ['defaults.gemini'], chainless: [] },
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));

    expect(await screen.findByText('invalid')).toBeInTheDocument();
    expect(screen.getByText(/dangling refs: defaults\.gemini/)).toBeInTheDocument();
    expect(screen.queryByText('Accept proposal')).not.toBeInTheDocument();
  });

  it('on web (not Electron), Accept is disabled with an explanation even for proposal-required (t/4163)', async () => {
    mockIsElectron = false;
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8, written: false,
      refusal: { reason: 'proposal-required', proposal },
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));

    expect(await screen.findByText('proposal-required')).toBeInTheDocument();
    expect(screen.getByText(/isn't available in the web app/i)).toBeInTheDocument();
    expect(screen.queryByText('Accept proposal')).not.toBeInTheDocument();
  });

  // ── t/4163#3/#4: a plain refresh is coerced to a dry run for everyone ─────

  it('coerced + no proposal: a clean dry run says nothing needs accepting, not "refused" (t/4163#3)', async () => {
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 8, written: false, coerced: true,
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));

    expect(await screen.findByText(/Checked: no changes/i)).toBeInTheDocument();
    expect(screen.queryByText(/refused the write/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Accept proposal')).not.toBeInTheDocument();
  });

  it('coerced + additive-only proposal: offers accept for the found models, sending the exact proposal (t/4163#4)', async () => {
    const user = userEvent.setup();
    const additiveProposal = { catalogFingerprint: 'sha256:fp', hash: 'sha256:additive', changes: [] };
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 9, written: false, coerced: true,
      proposal: additiveProposal,
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));

    expect(await screen.findByText(/There are model changes to accept/i)).toBeInTheDocument();

    mockApi.refreshAIModels.mockResolvedValueOnce({ ...cleanBackends, totalModels: 9, written: true });
    await user.type(screen.getByPlaceholderText('Your name'), 'Jeffrey Snover');
    await user.type(screen.getByPlaceholderText('Why this change is correct'), 'New models look good');
    await user.click(screen.getByText('Accept proposal'));

    expect(mockApi.refreshAIModels).toHaveBeenLastCalledWith({
      accept: { proposal: additiveProposal, approvedBy: 'Jeffrey Snover', reason: 'New models look good' },
    });
  });

  it('coerced + additive-only proposal on web: Accept stays disabled like any other coerced result (t/4163#4)', async () => {
    mockIsElectron = false;
    const user = userEvent.setup();
    mockApi.refreshAIModels.mockResolvedValueOnce({
      ...cleanBackends, totalModels: 9, written: false, coerced: true,
      proposal: { catalogFingerprint: 'sha256:fp', hash: 'sha256:additive', changes: [] },
    });
    render(<SettingsDialog onClose={onClose} />);
    await user.click(screen.getByText('Refresh Models'));

    expect(await screen.findByText(/There are model changes to accept/i)).toBeInTheDocument();
    expect(screen.getByText(/isn't available in the web app/i)).toBeInTheDocument();
    expect(screen.queryByText('Accept proposal')).not.toBeInTheDocument();
  });
  // t/992 (Diagnostics, from the PI): Show Keys layout and the verify wording.
  describe('API Keys: Show Keys (t/992)', () => {
    const openKeys = async () => {
      mockApi.getApiKeys.mockImplementation(async (backend: string) => (backend === 'openai' || backend === 'gemini' ? [{ index: 0, masked: backend === 'openai' ? '••••tu1g' : '••••thBw' }] : []));
      const user = userEvent.setup();
      render(<SettingsDialog onClose={onClose} />);
      await user.click(screen.getByRole('tab', { name: 'API Keys' }));
      await user.click(await screen.findByRole('button', { name: /Show Keys/ }));
      return user;
    };

    it('the remove confirmation keeps the key it is about visible and stays inside its own group', async () => {
      const user = await openKeys();
      await user.click(await screen.findByRole('button', { name: 'Remove key ••••tu1g' }));
      const text = screen.getByText(/Remove key/);
      expect(text.textContent).toContain('••••tu1g');
      // the OpenAI group still shows its own backend row, and the other key (Gemini) is untouched
      expect(screen.getByRole('button', { name: 'Remove key ••••thBw' })).toBeInTheDocument();
      expect(text.closest('.settings-key-backend-group')?.textContent).toContain('OpenAI');
    });

    it('a verify that hits the rate limit says so and when to retry, not "check network"', async () => {
      mockApi.verifyStoredKeys.mockRejectedValue(Object.assign(new Error('Rate limit exceeded. Retry in 60s.'), { httpStatus: 429, retryAfterS: 60 }));
      const user = await openKeys();
      const verify = (await screen.findAllByRole('button', { name: 'Verify' }))[0];
      await user.click(verify);
      expect(await screen.findByText('Rate limited, retry in 60 s')).toBeInTheDocument();
      expect(screen.queryByText(/check network/)).toBeNull();
    });

    it('the remove confirmation focuses Cancel, and Escape cancels it without closing the dialog', async () => {
      const user = await openKeys();
      await user.click(await screen.findByRole('button', { name: 'Remove key ••••tu1g' }));
      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
      await user.keyboard('{Escape}');
      expect(screen.queryByText(/Remove key ••••tu1g\?/)).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('after Escape the confirmation is gone and the key row is back with its remove button', async () => {
      const user = await openKeys();
      await user.click(await screen.findByRole('button', { name: 'Remove key ••••tu1g' }));
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Remove key ••••tu1g' })).toBeInTheDocument();
    });

    it('Escape alone resets the delete-all confirmation without closing the dialog', async () => {
      const user = await openKeys();
      await user.click(await screen.findByRole('button', { name: 'Delete all stored API keys' }));
      expect(screen.getByText(/Delete all API keys\?/)).toBeInTheDocument();
      await user.keyboard('{Escape}');
      expect(screen.queryByText(/Delete all API keys\?/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Delete all stored API keys' })).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('the verify result is announced politely (role=status)', async () => {
      mockApi.verifyStoredKeys.mockRejectedValue(Object.assign(new Error('x'), { httpStatus: 429, retryAfterS: 60 }));
      const user = await openKeys();
      await user.click((await screen.findAllByRole('button', { name: 'Verify' }))[0]);
      const line = await screen.findByText('Rate limited, retry in 60 s');
      expect(line.closest('[role="status"]')).toHaveAttribute('aria-live', 'polite');
    });
  });

  describe('Test Keys 429 (t/992)', () => {
    it('says Rate limited with the retry time, not "Verification failed"', async () => {
      mockApi.hasApiKey.mockImplementation(async (b: string) => b === 'gemini');
      mockApi.verifyStoredKeys.mockRejectedValue(Object.assign(new Error('x'), { httpStatus: 429, retryAfterS: 12 }));
      const user = userEvent.setup();
      render(<SettingsDialog onClose={onClose} />);
      await user.click(screen.getByRole('tab', { name: 'API Keys' }));
      await user.click(await screen.findByRole('button', { name: 'Test Keys' }));
      expect(await screen.findByText('Rate limited, retry in 12 s')).toBeInTheDocument();
      expect(screen.queryByText('Verification failed')).toBeNull();
    });

    it('the Test Keys results container is announced politely (role=status)', async () => {
      mockApi.hasApiKey.mockImplementation(async (b: string) => b === 'gemini');
      mockApi.verifyStoredKeys.mockRejectedValue(Object.assign(new Error('x'), { httpStatus: 429, retryAfterS: 12 }));
      const user = userEvent.setup();
      render(<SettingsDialog onClose={onClose} />);
      await user.click(screen.getByRole('tab', { name: 'API Keys' }));
      await user.click(await screen.findByRole('button', { name: 'Test Keys' }));
      const line = await screen.findByText('Rate limited, retry in 12 s');
      expect(line.closest('[role="status"]')).toHaveAttribute('aria-live', 'polite');
    });
  });

  describe('verifyFailureLine (t/992)', () => {
    it('429: rate limited with the server retry-after, rounded up, default 60', () => {
      expect(verifyFailureLine({ httpStatus: 429, retryAfterS: 33.2 })).toBe('Rate limited, retry in 34 s');
      expect(verifyFailureLine({ httpStatus: 429 })).toBe('Rate limited, retry in 60 s');
    });
    it('retryAfterS 0 or negative falls back to the 60 s default', () => {
      expect(verifyFailureLine({ httpStatus: 429, retryAfterS: 0 })).toBe('Rate limited, retry in 60 s');
      expect(verifyFailureLine({ httpStatus: 429, retryAfterS: -5 })).toBe('Rate limited, retry in 60 s');
    });
    it('anything else keeps the network line', () => {
      expect(verifyFailureLine(new Error('Failed to fetch'))).toBe('Verification failed — check network');
      expect(verifyFailureLine({ httpStatus: 500 })).toBe('Verification failed — check network');
      expect(verifyFailureLine(null)).toBe('Verification failed — check network');
    });
  });
});
