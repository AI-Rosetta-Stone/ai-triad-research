// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2036 — NewChatDialog's backendState callback (now handed to the shared ModelPicker, t/4774)
// must still de-conflate the 3 states: every backend stays selectable in the list (never
// filtered out); no-key is selectable "(bring your own key)"; tier-forbidden is honestly
// "(sign in to use)"; a free-tier-pool backend stays plain (usable without a key). ModelPicker
// itself is stubbed here (own coverage in ModelPicker.test.tsx, t/4770) so these tests exercise
// only NewChatDialog's own gating closure, same convention as InquiryAskPanel.test.tsx.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';

const TEST_BACKENDS = ['gemini', 'moonshot', 'azure'] as const;

interface MockTemperature { value: number; onChange: (v: number) => void; hint?: string }

vi.mock('../shared/ModelPicker', () => ({
  ModelPicker: ({ backendState, temperature }: {
    backendState?: (b: string) => { selectable: boolean; suffix: string };
    temperature?: MockTemperature;
  }) => (
    <div data-testid="model-picker">
      {TEST_BACKENDS.map((b) => {
        const s = backendState?.(b) ?? { selectable: true, suffix: '' };
        return <div key={b} data-testid={`backend-state-${b}`}>{String(s.selectable)}{s.suffix}</div>;
      })}
      {temperature && (
        <div data-testid="temperature">
          <span data-testid="temperature-value">{temperature.value}</span>
          <span data-testid="temperature-hint">{temperature.hint}</span>
          <button onClick={() => temperature.onChange(1.5)}>set temperature</button>
        </div>
      )}
    </div>
  ),
}));

const { mockApi, mockCreateChat, mockRegistry } = vi.hoisted(() => ({
  mockApi: {
    hasApiKey: vi.fn().mockResolvedValue(false),
    getAvailableBackends: vi.fn().mockResolvedValue([]),
    openChatWindow: vi.fn(),
  },
  mockCreateChat: vi.fn().mockResolvedValue('chat-1'),
  mockRegistry: { povs: {} as Record<string, { id: string; label: string }[]> },
}));
vi.mock('@bridge', () => ({ api: mockApi }));
// t/3158: the recorder is a shared hoisted mock so a test can assert what the dialog records.
const { mockRecord } = vi.hoisted(() => ({ mockRecord: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord }) }));
vi.mock('@lib/schema/povTags', () => ({ loadPovTagRegistry: () => mockRegistry }));

vi.mock('../../hooks/useChatStore', () => ({
  useChatStore: () => ({ createChat: mockCreateChat, loadChat: vi.fn() }),
}));

// t/3129: the store's camp keys are switchable (mockStoreCampKeys.value) so a test can render the
// dialog under a non-AI topic; campKeysOf prefers the store's own keys over the bound topic's.
const { mockStoreCampKeys } = vi.hoisted(() => ({
  mockStoreCampKeys: { value: ['accelerationist', 'safetyist', 'skeptic'] as string[] },
}));
const { useTaxonomyStoreMock, mockPovNodes } = vi.hoisted(() => {
  const nodes: Record<string, { id: string; pov_tags?: string[] }[]> = {
    accelerationist: [], safetyist: [], skeptic: [],
  };
  return {
    mockPovNodes: nodes,
    useTaxonomyStoreMock: Object.assign(
      () => ({ aiBackend: 'gemini' as const, geminiModel: 'gemini-flash' }),
      { getState: () => ({
        campKeys: mockStoreCampKeys.value,
        accelerationist: { nodes: nodes.accelerationist },
        safetyist: { nodes: nodes.safetyist },
        skeptic: { nodes: nodes.skeptic },
      }) },
    ),
  };
});
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: useTaxonomyStoreMock,
  AI_BACKENDS: [
    { value: 'gemini', label: 'Google Gemini' },
    { value: 'moonshot', label: 'Moonshot' },
    { value: 'azure', label: 'Azure OpenAI' },
  ],
  MODELS_BY_BACKEND: {
    gemini: [{ value: 'gemini-flash', label: 'Flash' }],
    moonshot: [{ value: 'kimi-k2', label: 'Kimi K2' }],
    azure: [{ value: 'gpt-4o-azure', label: 'GPT-4o (Azure)' }],
  },
}));

let mockTier: { allowedBackends: string[] } | null = null;
let mockIsFree = false;
vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: mockTier }),
  isFreeTier: () => mockIsFree,
}));

// t/2763: NewChatDialog reads the active topic (useTopic) for its default camp; the AI topic's first camp is Accelerationist.
// t/3098: useSpeakerCamp reads topic.campByKey — the mock carries the AI topic's three camps (with prefixes),
// so the chip wiring behaves as on the real AI topic.
// t/3129: the camps are switchable (mockTopicCamps.value) so a test can render the dialog under a non-AI topic.
// t/3158: the topic id is switchable too (mockTopicId.value) — seatInfoFor treats only the built-in AI id as built-in.
const { mockTopicCamps, mockTopicId } = vi.hoisted(() => ({
  mockTopicCamps: {
    value: [
      { key: 'accelerationist', label: 'Accelerationist', prefix: 'acc' },
      { key: 'safetyist', label: 'Safetyist', prefix: 'saf' },
      { key: 'skeptic', label: 'Skeptic', prefix: 'skp' },
    ] as Array<{ key: string; label: string; prefix: string }>,
  },
  mockTopicId: { value: 'test-topic' },
}));
vi.mock('../../topic/TopicProvider', () => ({
  useTopic: () => ({
    id: mockTopicId.value,
    camps: mockTopicCamps.value,
    campByKey: (key: string) => mockTopicCamps.value.find((c) => c.key === key),
  }),
}));

// t/3158: persona reads are switchable (mockTopicPersona.mockImplementation) so a test can simulate a
// bound pack, the built-in topic's soul table, or the failed-binding throw — without binding real personas.
const { mockTopicPersona } = vi.hoisted(() => ({ mockTopicPersona: vi.fn() }));
vi.mock('../../topic/personas', () => ({ topicPersona: (id: string) => mockTopicPersona(id) }));
mockTopicPersona.mockImplementation(() => { throw new Error('personas unbound in test'); });

import { NewChatDialog } from './NewChatDialog';

async function renderAndWaitForGating() {
  render(<NewChatDialog onClose={vi.fn()} />);
  // backendState is recomputed once hasApiKey/getAvailableBackends resolve; wait for that.
  return screen.findByTestId('backend-state-azure');
}

describe('NewChatDialog backendState (t/2036, now fed to the shared ModelPicker — t/4774)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTier = null;
    mockIsFree = false;
    mockApi.hasApiKey.mockResolvedValue(false);
    mockRegistry.povs = {};
    mockCreateChat.mockResolvedValue('chat-1');
  });

  it('renders all 3 states — no filtering-out; no-key selectable, tier-restricted honest', async () => {
    mockApi.getAvailableBackends.mockResolvedValue([
      { id: 'gemini', available: true },                            // #1
      { id: 'moonshot', available: false, reason: 'no_key' },       // #2
      { id: 'azure', available: false, reason: 'tier_restricted' }, // #3
    ]);
    await renderAndWaitForGating();
    // #3 present (not filtered out) + honest + disabled
    expect(screen.getByTestId('backend-state-azure')).toHaveTextContent('false (sign in to use)');
    // #2 selectable BYOK
    expect(screen.getByTestId('backend-state-moonshot')).toHaveTextContent('true (bring your own key)');
    // #1 plain
    expect(screen.getByTestId('backend-state-gemini')).toHaveTextContent('true');
    expect(screen.getByTestId('backend-state-gemini')).not.toHaveTextContent('key');
  });

  it('free-tier-pool backend stays plain + selectable (usable without a key)', async () => {
    mockIsFree = true;
    mockTier = { allowedBackends: ['gemini'] };
    // Server reports gemini no_key (pool key isn't in keyStore), but it's free-tier usable.
    mockApi.getAvailableBackends.mockResolvedValue([{ id: 'gemini', available: false, reason: 'no_key' }]);
    await renderAndWaitForGating();
    expect(screen.getByTestId('backend-state-gemini')).toHaveTextContent('true');
    expect(screen.getByTestId('backend-state-gemini')).not.toHaveTextContent('key'); // no suffix
  });
});

describe('NewChatDialog POV tag wiring (t/3959)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTopicId.value = BUILTIN_AI_CONTEXT.id; // t/3509: the tag registry is the AI topic's
    mockTier = null;
    mockIsFree = false;
    mockApi.hasApiKey.mockResolvedValue(false);
    mockCreateChat.mockResolvedValue('chat-1');
    mockPovNodes.accelerationist = [];
    mockPovNodes.safetyist = [];
  });

  it('passes undefined tag to createChat when no POV tag is selected', async () => {
    mockRegistry.povs = {};
    const user = userEvent.setup();
    render(<NewChatDialog onClose={vi.fn()} />);
    await user.type(screen.getByPlaceholderText(/explore/i), 'topic');
    await user.click(screen.getByRole('button', { name: /start chat/i }));
    expect(mockCreateChat).toHaveBeenCalledWith('brainstorm', 'accelerationist', 'topic', undefined, undefined, 0.7);
  });

  it('disables Start for Scope below the minimum, and for Prioritize at zero tagged nodes (TL t/3957#7, t/3959#5)', async () => {
    mockRegistry.povs = { accelerationist: [{ id: 'critical', label: 'Critical' }] };
    mockPovNodes.accelerationist = []; // zero nodes carry the tag
    const user = userEvent.setup();
    render(<NewChatDialog onClose={vi.fn()} />);
    await user.type(screen.getByPlaceholderText(/explore/i), 'topic');
    await user.selectOptions(screen.getByLabelText('accelerationist tag'), 'critical');

    // Scope: below the 5-node minimum.
    expect(screen.getByRole('button', { name: /start chat/i })).toBeDisabled();

    // Prioritize: still blocked, because zero nodes carry the tag (no floor above zero otherwise).
    await user.click(screen.getByLabelText('Prioritize'));
    expect(screen.getByRole('button', { name: /start chat/i })).toBeDisabled();
    expect(mockCreateChat).not.toHaveBeenCalled();
  });

  it('passes the selected tag to createChat once Prioritize has at least one tagged node', async () => {
    mockRegistry.povs = { accelerationist: [{ id: 'critical', label: 'Critical' }] };
    mockPovNodes.accelerationist = [{ id: 'a1', pov_tags: ['critical'] }];
    const user = userEvent.setup();
    render(<NewChatDialog onClose={vi.fn()} />);
    await user.type(screen.getByPlaceholderText(/explore/i), 'topic');
    await user.selectOptions(screen.getByLabelText('accelerationist tag'), 'critical');
    await user.click(screen.getByLabelText('Prioritize'));
    expect(screen.getByRole('button', { name: /start chat/i })).not.toBeDisabled();
    await user.click(screen.getByRole('button', { name: /start chat/i }));
    expect(mockCreateChat).toHaveBeenCalledWith(
      'brainstorm', 'accelerationist', 'topic', undefined,
      { pov_tag: 'critical', tag_mode: 'prioritize' }, 0.7,
    );
  });

  it('resets the tag when the POV changes', async () => {
    mockRegistry.povs = {
      accelerationist: [{ id: 'critical', label: 'Critical' }],
      safetyist: [{ id: 'cautious', label: 'Cautious' }],
    };
    const user = userEvent.setup();
    render(<NewChatDialog onClose={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText('accelerationist tag'), 'critical');
    // t/1399: the camp name now also appears in the About trigger's hidden text, so pick the radio by role.
    await user.click(screen.getByRole('radio', { name: /Safetyist/ }));
    expect(screen.getByLabelText('safetyist tag')).toHaveValue('');
  });
});

describe('NewChatDialog starter-chip prefill (t/4536)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTier = null;
    mockIsFree = false;
    mockApi.hasApiKey.mockResolvedValue(false);
    mockRegistry.povs = {};
    mockCreateChat.mockResolvedValue('chat-1');
  });

  it('seeds mode and topic from initialMode/initialTopic, and focuses the first POVer choice', () => {
    render(<NewChatDialog onClose={vi.fn()} initialMode="decide" initialTopic="Work through a policy decision" />);
    expect(screen.getByDisplayValue('Work through a policy decision')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start chat/i })).not.toBeDisabled();
    expect(document.activeElement).toHaveAttribute('name', 'chatPover');
  });

  it('starts with an empty topic and no forced focus when opened unprefilled', () => {
    render(<NewChatDialog onClose={vi.fn()} />);
    expect(screen.getByPlaceholderText(/explore/i)).toHaveValue('');
  });

  it('creates the chat with the prefilled mode once a topic is given', async () => {
    const user = userEvent.setup();
    render(<NewChatDialog onClose={vi.fn()} initialMode="inform" initialTopic="Strongest evidence for the Accelerationist case" />);
    await user.click(screen.getByRole('button', { name: /start chat/i }));
    expect(mockCreateChat).toHaveBeenCalledWith(
      'inform', 'accelerationist', 'Strongest evidence for the Accelerationist case', undefined, undefined, 0.4,
    );
  });
});

// t/4774 AC3/AC4: the temperature slider defaults to the selected mode's value and follows mode
// changes until the user edits it; the edited value is what's sent to createChat.
describe('NewChatDialog temperature (t/4774)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTier = null;
    mockIsFree = false;
    mockApi.hasApiKey.mockResolvedValue(false);
    mockRegistry.povs = {};
    mockCreateChat.mockResolvedValue('chat-1');
  });

  it('defaults the slider to the initial mode\'s temperature', () => {
    render(<NewChatDialog onClose={vi.fn()} />);
    expect(screen.getByTestId('temperature-value')).toHaveTextContent('0.7'); // brainstorm default
  });

  it('follows the mode default when the mode changes and the slider has not been touched', async () => {
    const user = userEvent.setup();
    render(<NewChatDialog onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Decide/ }));
    expect(screen.getByTestId('temperature-value')).toHaveTextContent('0.3'); // decide default
  });

  it('stops following mode changes once the user edits the slider, and sends the edited value', async () => {
    const user = userEvent.setup();
    render(<NewChatDialog onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'set temperature' }));
    expect(screen.getByTestId('temperature-value')).toHaveTextContent('1.5');

    await user.click(screen.getByRole('button', { name: /Decide/ }));
    expect(screen.getByTestId('temperature-value')).toHaveTextContent('1.5'); // stays, not decide's 0.3

    await user.type(screen.getByPlaceholderText(/decision/i), 'topic');
    await user.click(screen.getByRole('button', { name: /start chat/i }));
    expect(mockCreateChat).toHaveBeenCalledWith('decide', 'accelerationist', 'topic', undefined, undefined, 1.5);
  });

  it('shows the mode\'s default in the hint, not a fixed value', () => {
    render(<NewChatDialog onClose={vi.fn()} />);
    expect(screen.getByTestId('temperature-hint')).toHaveTextContent("Brainstorm's default is 0.7");
  });
});

// t/4901: shared dialog a11y contract (role/aria-modal/aria-labelledby, Esc), via useDialog.
describe('NewChatDialog a11y (t/4901)', () => {
  it('has role="dialog", aria-modal, and aria-labelledby pointing at the heading', () => {
    render(<NewChatDialog onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', screen.getByText('New Chat').id);
  });

  it('Esc calls onClose', () => {
    const onClose = vi.fn();
    render(<NewChatDialog onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

// t/1399 (Design p/53#82): each perspective option has an About trigger beside it, outside the radio's label.
describe('NewChatDialog About triggers (t/1399)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTier = null;
    mockIsFree = false;
    mockApi.hasApiKey.mockResolvedValue(false);
    mockApi.getAvailableBackends.mockResolvedValue([]);
    mockRegistry.povs = {};
    mockTopicId.value = BUILTIN_AI_CONTEXT.id; // t/3350: the About trigger shows on the built-in AI topic only
  });
  afterEach(() => {
    mockTopicId.value = 'test-topic';
  });

  const about =(camp: string) => screen.getByRole('button', { name: new RegExp(`^About ${camp}\\b`) });

  it('has one trigger per camp, named for its camp, outside the radio label', () => {
    render(<NewChatDialog onClose={vi.fn()} />);
    for (const camp of ['Accelerationist', 'Safetyist', 'Skeptic']) {
      const b = about(camp);
      expect(b).toHaveAccessibleName(`About ${camp} perspective`);
      expect(b.closest('label')).toBeNull();
      expect(b).toHaveAttribute('aria-haspopup', 'dialog');
    }
    // the radios keep their own names (no About text inside the option)
    expect(screen.getByRole('radio', { name: /^Safetyist/ })).toBeInTheDocument();
  });

  it('is its own tab stop right after its radio', async () => {
    const user = userEvent.setup();
    render(<NewChatDialog onClose={vi.fn()} />);
    screen.getByRole('radio', { name: /^Accelerationist/ }).focus();
    await user.tab();
    expect(about('Accelerationist')).toHaveFocus();
  });

  it('opening a card does not change the selected radio and does not close the dialog', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<NewChatDialog onClose={onClose} />);
    const accelerationist = screen.getByRole('radio', { name: /^Accelerationist/ }) as HTMLInputElement;
    expect(accelerationist.checked).toBe(true);
    await user.click(about('Safetyist'));
    expect(screen.getByRole('dialog', { name: 'About this perspective' })).toBeInTheDocument();
    expect(accelerationist.checked).toBe(true);
    expect((screen.getByRole('radio', { name: /^Safetyist/ }) as HTMLInputElement).checked).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Escape closes only the card and returns focus to the trigger', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<NewChatDialog onClose={onClose} />);
    const trigger = about('Skeptic');
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'About this perspective' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'About this perspective' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(trigger).toHaveFocus();
  });
});

// t/1490: Home's 'Chat with this camp' opens New Chat with the camp preselected.
describe('NewChatDialog initialCamp (t/1490)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTier = null;
    mockIsFree = false;
    mockApi.hasApiKey.mockResolvedValue(false);
    mockApi.getAvailableBackends.mockResolvedValue([]);
    mockRegistry.povs = {};
    mockCreateChat.mockResolvedValue('chat-1');
  });

  const checked = () => (screen.getAllByRole('radio') as HTMLInputElement[]).filter(r => r.checked).map(r => r.closest('label')?.textContent ?? '');

  it('selects the given camp', () => {
    render(<NewChatDialog onClose={vi.fn()} initialCamp="safetyist" />);
    expect(checked()).toHaveLength(1);
    expect(checked()[0]).toMatch(/^Safetyist/);
  });

  it('keeps Accelerationist when no camp is given', () => {
    render(<NewChatDialog onClose={vi.fn()} />);
    expect(checked()[0]).toMatch(/^Accelerationist/);
  });

  it('the chat is created with that camp', async () => {
    const user = userEvent.setup();
    render(<NewChatDialog onClose={vi.fn()} onCreated={vi.fn()} initialCamp="skeptic" />);
    await user.type(screen.getByPlaceholderText('What do you want to explore?'), 'A question');
    await user.click(screen.getByRole('button', { name: 'Start Chat' }));
    expect(mockCreateChat).toHaveBeenCalledWith('brainstorm', 'skeptic', 'A question', undefined, undefined, expect.any(Number));
  });
});

describe('NewChatDialog seat list under a non-AI topic (t/3129)', () => {
  const aiCamps = [
    { key: 'accelerationist', label: 'Accelerationist', prefix: 'acc' },
    { key: 'safetyist', label: 'Safetyist', prefix: 'saf' },
    { key: 'skeptic', label: 'Skeptic', prefix: 'skp' },
  ];
  beforeEach(() => {
    vi.clearAllMocks();
    mockRegistry.povs = {};
    mockStoreCampKeys.value = ['alpha', 'beta'];
    mockTopicCamps.value = [
      { key: 'alpha', label: 'Alpha', prefix: 'alp' },
      { key: 'beta', label: 'Beta', prefix: 'bet' },
    ];
  });
  afterEach(() => {
    mockStoreCampKeys.value = ['accelerationist', 'safetyist', 'skeptic'];
    mockTopicCamps.value = aiCamps;
  });

  it('lists the open topic\'s own seats and never the AI values', () => {
    render(<NewChatDialog onClose={vi.fn()} />);
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    expect(screen.queryByText('Accelerationist')).toBeNull();
    expect(screen.queryByText('Safetyist')).toBeNull();
    expect(screen.queryByText('Skeptic')).toBeNull();
    // The About chip opens a perspective profile, which only the AI camps have (t/2757 makes it topic-aware).
    expect(screen.queryAllByText('About')).toHaveLength(0);
  });
});

// t/3158: the "Talk to" description. seatInfoFor carries `personality` for the built-in AI topic's seats only;
// a pack topic's seats fall back to their pack persona (t/3130#3's pattern); a failed persona binding degrades
// to empty descriptions, never a crashed dialog.
describe('NewChatDialog seat descriptions (t/3158)', () => {
  const aiCamps = [
    { key: 'accelerationist', label: 'Accelerationist', prefix: 'acc' },
    { key: 'safetyist', label: 'Safetyist', prefix: 'saf' },
    { key: 'skeptic', label: 'Skeptic', prefix: 'skp' },
  ];
  const packCamps = [
    { key: 'alpha', label: 'Alpha', prefix: 'alp' },
    { key: 'beta', label: 'Beta', prefix: 'bet' },
  ];
  beforeEach(() => {
    vi.clearAllMocks();
    mockRegistry.povs = {};
    mockStoreCampKeys.value = packCamps.map(c => c.key);
    mockTopicCamps.value = packCamps;
    mockTopicId.value = 'test-topic';
    mockTopicPersona.mockImplementation(() => { throw new Error('personas failed to bind'); });
  });
  afterEach(() => {
    mockStoreCampKeys.value = ['accelerationist', 'safetyist', 'skeptic'];
    mockTopicCamps.value = aiCamps;
    mockTopicId.value = 'test-topic';
    mockTopicPersona.mockImplementation(() => { throw new Error('personas unbound in test'); });
  });

  it('shows the pack persona\'s personality for a pack topic\'s seats', () => {
    mockTopicPersona.mockImplementation((id: string) => ({ soul: { personality: `Personality of ${id}` } }));
    render(<NewChatDialog onClose={vi.fn()} />);
    expect(screen.getByText('Personality of alpha')).toBeTruthy();
    expect(screen.getByText('Personality of beta')).toBeTruthy();
    // Nothing recorded: the reads succeeded, so there is nothing to report.
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('keeps the built-in topic\'s soul-doc descriptions, without reading pack personas', () => {
    mockStoreCampKeys.value = ['accelerationist', 'safetyist', 'skeptic'];
    mockTopicCamps.value = aiCamps;
    mockTopicId.value = BUILTIN_AI_CONTEXT.id;
    render(<NewChatDialog onClose={vi.fn()} />);
    // POVER_INFO's accelerationist personality comes from the soul doc JSON.
    expect(screen.getByText(/Confident, forward-looking/)).toBeTruthy();
    expect(mockTopicPersona).not.toHaveBeenCalled();
  });

  it('degrades to empty descriptions when a topic\'s personas failed to bind, and records it', () => {
    render(<NewChatDialog onClose={vi.fn()} />);
    // The rows still render — a degraded persona read never takes the dialog down.
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    expect(screen.queryAllByText('Personality of')).toHaveLength(0);
    expect(mockRecord).toHaveBeenCalled();
  });
});
