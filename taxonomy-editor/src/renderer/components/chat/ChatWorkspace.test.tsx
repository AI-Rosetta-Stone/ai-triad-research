// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import userEvent from '@testing-library/user-event';

// ── Mocks ────────────────────────────────────────────────

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => (
    <div data-testid="markdown">{children}</div>
  ),
}));
vi.mock('remark-gfm', () => ({ default: {} }));

const mockSendMessage = vi.fn();
const mockGenerateOpening = vi.fn();
const mockChangeMode = vi.fn();

let mockChatStoreState: Record<string, unknown> = {};

vi.mock('../../hooks/useChatStore', () => ({
  useChatStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = {
      activeChat: null,
      chatLoading: false,
      chatError: null,
      chatGenerating: false,
      chatActivity: null,
      chatProgress: null,
      sendMessage: mockSendMessage,
      generateOpening: mockGenerateOpening,
      changeMode: mockChangeMode,
      ...mockChatStoreState,
    };
    return selector ? selector(state) : state;
  },
}));

const mockTaxonomyState: { communityServerUrl: string } = { communityServerUrl: '' };
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(() => ({
    accelerationist: { nodes: [] },
    safetyist: { nodes: [] },
    skeptic: { nodes: [] },
    situations: { nodes: [] },
  }), { getState: () => mockTaxonomyState }),
}));

vi.mock('../../hooks/useAuthStatus', () => ({
  useUserProfile: () => null,
}));

const mockExportChatToFile = vi.fn().mockResolvedValue({ cancelled: false, filePath: '/tmp/chat.md' });
const mockSubmitToCommunity = vi.fn().mockResolvedValue(undefined);

let mockIsElectron = false;
vi.mock('@bridge', () => ({
  isElectronMode: () => mockIsElectron,
  api: {
    submitToCommunity: (...args: unknown[]) => mockSubmitToCommunity(...args),
    exportChatToFile: (...args: unknown[]) => mockExportChatToFile(...args),
  },
}));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

vi.mock('@lib/debate/poverInfo', () => ({
  POVER_INFO: {
    accelerationist: { label: 'Accelerationist', color: '#e74c3c' },
    safetyist: { label: 'Safetyist', color: '#2ecc71' },
    skeptic: { label: 'Skeptic', color: '#3498db' },
  },
}));

vi.mock('../../types/debate', () => ({
  POVER_INFO: {
    accelerationist: { label: 'Accelerationist', color: '#e74c3c' },
    safetyist: { label: 'Safetyist', color: '#2ecc71' },
    skeptic: { label: 'Skeptic', color: '#3498db' },
  },
}));

vi.mock('../../types/chat', () => ({
  CHAT_MODE_INFO: {
    brainstorm: { label: 'Brainstorm', description: 'Explore ideas freely' },
    inform: { label: 'Inform', description: 'Learn about a topic' },
    decide: { label: 'Decide', description: 'Work through a decision' },
  },
}));

vi.mock('@lib/debate/nodeIdUtils', () => ({
  nodePovFromId: (id: string) => id.split('-')[0] === 'acc' ? 'accelerationist' : id.split('-')[0] === 'saf' ? 'safetyist' : 'skeptic',
  nodeTypeFromId: () => 'pov',
}));

vi.mock('../taxonomy/NodeDetail', () => ({
  NodeDetail: () => <div data-testid="node-detail" />,
}));

vi.mock('../debate/SituationDetail', () => ({
  SituationDetail: () => <div data-testid="situation-detail" />,
}));

vi.mock('../shared/CommunityShareBanner', () => ({
  CommunityShareBanner: ({ onDismiss }: { onDismiss: () => void }) => (
    <div data-testid="share-banner"><button onClick={onDismiss}>Dismiss</button></div>
  ),
}));

import { ChatWorkspace } from './ChatWorkspace';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

function makeChat(overrides: Record<string, unknown> = {}) {
  return {
    id: 'chat-1',
    title: 'Test Chat',
    mode: 'brainstorm',
    topic: 'AI Safety',
    pover: 'accelerationist',
    transcript: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('ChatWorkspace', () => {
  beforeEach(() => {
    mockChatStoreState = {};
    mockSendMessage.mockClear();
    mockGenerateOpening.mockClear();
    mockChangeMode.mockClear();
    mockExportChatToFile.mockClear();
    mockSubmitToCommunity.mockReset();
    mockSubmitToCommunity.mockResolvedValue(undefined);
  });

  it('shows loading state when chatLoading is true', () => {
    mockChatStoreState = { chatLoading: true };
    render(<ChatWorkspace />);
    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });

  it('shows empty state when no active chat', () => {
    mockChatStoreState = { activeChat: null };
    render(<ChatWorkspace />);
    expect(screen.getByText('Select a chat or start a new one.')).toBeInTheDocument();
  });

  it('renders chat header with camp chip, mode pill, and the question card', () => {
    mockChatStoreState = { activeChat: makeChat() };
    render(<ChatWorkspace />);
    // t/4724: "Accelerationist" appears twice by design — the header's camp chip and the
    // always-visible Session panel's "Talking to" row.
    expect(screen.getAllByText('Accelerationist').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('AI Safety')).toBeInTheDocument();
    expect(screen.getByText('BRAINSTORM')).toBeInTheDocument(); // header's read-only mode pill
    // The segmented mode control moved into the composer (t/4724).
    expect(screen.getByRole('button', { name: 'Brainstorm' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inform' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decide' })).toBeInTheDocument();
  });

  it('renders transcript messages', () => {
    mockChatStoreState = {
      activeChat: makeChat({
        transcript: [
          { id: 'm1', speaker: 'user', content: 'Hello there', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
          { id: 'm2', speaker: 'accelerationist', content: 'Greetings!', taxonomy_refs: [], timestamp: '2026-01-01T00:01:00Z' },
        ],
      }),
    };
    render(<ChatWorkspace />);
    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.getByText('Hello there')).toBeInTheDocument();
    expect(screen.getByText('Greetings!')).toBeInTheDocument();
  });

  // t/4855 (t/4848 follow-up): the How panel's Raw Prompt/Response read the real ChatEntry
  // fields when the server has captured them, falling back to "not available" otherwise.
  it('shows the real raw prompt/response in the How panel when captured', async () => {
    const user = userEvent.setup();
    mockChatStoreState = {
      activeChat: makeChat({
        transcript: [
          {
            id: 'm1', speaker: 'accelerationist', content: 'Answer', taxonomy_refs: [],
            timestamp: '2026-01-01T00:00:00Z', raw_prompt: 'The full prompt text', raw_response: 'The raw model text',
          },
        ],
      }),
    };
    render(<ChatWorkspace />);
    await user.click(screen.getByRole('button', { name: 'How' }));
    expect(screen.getByText('The full prompt text')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Raw Response' }));
    expect(screen.getByText('The raw model text')).toBeInTheDocument();
  });

  it('says "not recorded" in the How panel when raw prompt/response are absent (t/165)', async () => {
    const user = userEvent.setup();
    mockChatStoreState = {
      activeChat: makeChat({
        transcript: [
          { id: 'm1', speaker: 'accelerationist', content: 'Answer', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
        ],
      }),
    };
    render(<ChatWorkspace />);
    await user.click(screen.getByRole('button', { name: 'How' }));
    expect(screen.getByText('Raw prompt not recorded for this message.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Raw Response/ }));
    expect(screen.getByText('Raw response not recorded for this message.')).toBeInTheDocument();
  });


  it('shows Methods links (Theory of Success and Theory of Operations) in Chat How panel (t/241)', async () => {
    const user = userEvent.setup();
    mockChatStoreState = {
      activeChat: makeChat({
        transcript: [
          { id: 'm1', speaker: 'accelerationist', content: 'Answer', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
        ],
      }),
    };
    render(<ChatWorkspace />);
    await user.click(screen.getByRole('button', { name: 'How' }));
    // Expand Methods section to show Chat's methods links
    await user.click(screen.getByRole('button', { name: /Methods/ }));
    // Methods section should render with the two Chat-specific links
    expect(screen.getByRole('link', { name: /^Theory of Success/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Theory of Operations/ })).toBeInTheDocument();
    // t/2478: both render through the shared DocLink, built from docPath (one doc-link look).
    expect(screen.getByRole('link', { name: /^Theory of Success/ })).toHaveAttribute('data-theory-link');
    expect(screen.getByRole('link', { name: /^Theory of Success/ }).getAttribute('href')).toMatch(/\/docs\/ux\/chat-tool-theory-of-success\.md$/);
  });
  it('an answer with no taxonomy refs says so under Why; a user message shows no such line (t/165)', () => {
    mockChatStoreState = {
      activeChat: makeChat({
        transcript: [
          { id: 'u1', speaker: 'user', content: 'Question', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
          { id: 'm1', speaker: 'accelerationist', content: 'Answer', taxonomy_refs: [], timestamp: '2026-01-01T00:00:01Z' },
        ],
      }),
    };
    render(<ChatWorkspace />);
    expect(screen.getAllByText('No taxonomy grounding recorded for this answer.')).toHaveLength(1);
  });

  it('renders input bar with textarea and send button', () => {
    mockChatStoreState = { activeChat: makeChat() };
    render(<ChatWorkspace />);
    expect(screen.getByPlaceholderText(/Ask the Accelerationist a follow-up/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
  });

  it('disables send button when input is empty', () => {
    mockChatStoreState = { activeChat: makeChat() };
    render(<ChatWorkspace />);
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('enables send button when input has text', async () => {
    mockChatStoreState = { activeChat: makeChat() };
    render(<ChatWorkspace />);
    const textarea = screen.getByPlaceholderText(/Ask the Accelerationist a follow-up/);
    await userEvent.type(textarea, 'test message');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('calls sendMessage and clears input on send button click', async () => {
    mockChatStoreState = { activeChat: makeChat() };
    render(<ChatWorkspace />);
    const textarea = screen.getByPlaceholderText(/Ask the Accelerationist a follow-up/);
    await userEvent.type(textarea, 'hello world');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(mockSendMessage).toHaveBeenCalledWith('hello world');
    expect(textarea).toHaveValue('');
  });

  it('displays error bar when chatError is set', () => {
    mockChatStoreState = { activeChat: makeChat(), chatError: 'Something went wrong' };
    render(<ChatWorkspace />);
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
  });

  it('disables textarea and send button while generating', () => {
    mockChatStoreState = { activeChat: makeChat(), chatGenerating: true };
    render(<ChatWorkspace />);
    expect(screen.getByPlaceholderText(/Ask the Accelerationist a follow-up/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('shows generating spinner when transcript is empty and generating', () => {
    mockChatStoreState = {
      activeChat: makeChat(),
      chatGenerating: true,
      chatActivity: 'Thinking...',
    };
    render(<ChatWorkspace />);
    expect(screen.getByText('Thinking...')).toBeInTheDocument();
  });

  describe('Export button', () => {
    it('renders disabled when transcript is empty', () => {
      mockChatStoreState = { activeChat: makeChat({ transcript: [] }) };
      render(<ChatWorkspace />);
      const btn = screen.getByRole('button', { name: 'Export chat' });
      expect(btn).toBeDisabled();
      expect(btn).toHaveAttribute('title', 'Nothing to export yet');
    });

    it('renders enabled when transcript has entries', () => {
      mockChatStoreState = {
        activeChat: makeChat({
          transcript: [
            { id: 'm1', speaker: 'accelerationist', content: 'Hello', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
          ],
        }),
      };
      render(<ChatWorkspace />);
      const btn = screen.getByRole('button', { name: 'Export chat' });
      expect(btn).toBeEnabled();
    });

    it('opens format menu on click with three options', async () => {
      mockChatStoreState = {
        activeChat: makeChat({
          transcript: [
            { id: 'm1', speaker: 'accelerationist', content: 'Hello', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
          ],
        }),
      };
      render(<ChatWorkspace />);
      await userEvent.click(screen.getByRole('button', { name: 'Export chat' }));
      const items = screen.getAllByRole('menuitem');
      expect(items).toHaveLength(3);
      expect(items.map(i => i.textContent)).toEqual(['PDF', 'Markdown', 'Text']);
    });

    it('calls exportChatToFile with correct args when a format is selected', async () => {
      const transcript = [
        { id: 'm1', speaker: 'accelerationist', content: 'Hello', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
      ];
      mockChatStoreState = { activeChat: makeChat({ transcript }) };
      render(<ChatWorkspace />);
      await userEvent.click(screen.getByRole('button', { name: 'Export chat' }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Markdown' }));
      expect(mockExportChatToFile).toHaveBeenCalledWith(
        transcript,
        'markdown',
        { title: 'AI Safety', mode: 'brainstorm', pov: 'accelerationist', baseUrl: undefined },
      );
    });

    it('sends the communityServerUrl setting as baseUrl so desktop PDF references become links (t/2502)', async () => {
      mockTaxonomyState.communityServerUrl = 'https://hosted.example';
      try {
        const transcript = [
          { id: 'm1', speaker: 'accelerationist', content: 'Hello', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
        ];
        mockChatStoreState = { activeChat: makeChat({ transcript }) };
        render(<ChatWorkspace />);
        await userEvent.click(screen.getByRole('button', { name: 'Export chat' }));
        await userEvent.click(screen.getByRole('menuitem', { name: 'PDF' }));
        expect(mockExportChatToFile).toHaveBeenCalledWith(
          transcript,
          'pdf',
          { title: 'AI Safety', mode: 'brainstorm', pov: 'accelerationist', baseUrl: 'https://hosted.example' },
        );
      } finally {
        mockTaxonomyState.communityServerUrl = '';
      }
    });

    describe('PDF print-dialog hint (t/2487)', () => {
      const openMenu = async () => {
        mockChatStoreState = { activeChat: makeChat({ transcript: [
          { id: 'm1', speaker: 'accelerationist', content: 'Hello', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
        ] }) };
        render(<ChatWorkspace />);
        await userEvent.click(screen.getByRole('button', { name: 'Export chat' }));
      };
      afterEach(() => { mockIsElectron = false; });

      it('on web the help line shows, is not a menuitem, and the PDF item is described by it', async () => {
        await openMenu();
        const help = screen.getByText(/turn off Headers and footers in the print dialog/);
        expect(screen.getAllByRole('menuitem')).toHaveLength(3);
        expect(screen.getByRole('menuitem', { name: 'PDF' })).toHaveAttribute('aria-describedby', help.id);
        expect(screen.getByRole('menuitem', { name: 'Markdown' })).not.toHaveAttribute('aria-describedby');
      });

      it('on desktop (which prints its own footer) there is no help line and no aria-describedby', async () => {
        mockIsElectron = true;
        await openMenu();
        expect(screen.queryByText(/Headers and footers/)).toBeNull();
        expect(screen.getByRole('menuitem', { name: 'PDF' })).not.toHaveAttribute('aria-describedby');
      });
    });

    it('closes menu on Escape and returns focus to button', async () => {
      mockChatStoreState = {
        activeChat: makeChat({
          transcript: [
            { id: 'm1', speaker: 'accelerationist', content: 'Hello', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
          ],
        }),
      };
      render(<ChatWorkspace />);
      const btn = screen.getByRole('button', { name: 'Export chat' });
      await userEvent.click(btn);
      expect(screen.getAllByRole('menuitem')).toHaveLength(3);
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    });
  });

  describe('a reply that is still streaming (t/2517)', () => {
    const chat = () => makeChat({ transcript: [
      { id: 'u1', speaker: 'user', content: 'Why?', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' },
    ] });

    it('shows the typing indicator, and no reply frame or braces, until the first prose arrives', () => {
      mockChatStoreState = { activeChat: chat(), chatGenerating: true, chatActivity: 'Thinking it over', chatStreamingText: null };
      const { container } = render(<ChatWorkspace />);
      expect(screen.getByText('Thinking it over')).toBeInTheDocument();
      expect(container.querySelector('[data-streaming]')).toBeNull();
      expect(container.textContent).not.toContain('{');
    });

    it('then shows the prose in the final reply frame (Why eyebrow, same bubble), aria-busy, not a live region, no raw JSON', () => {
      mockChatStoreState = { activeChat: chat(), chatGenerating: true, chatActivity: 'Thinking it over', chatStreamingText: 'To rigorously assess' };
      const { container } = render(<ChatWorkspace />);
      const msg = container.querySelector('[data-streaming]') as HTMLElement;
      expect(msg).toHaveAttribute('aria-busy', 'true');
      expect(msg).toHaveClass('chat-speaker-accelerationist');
      expect(msg.querySelector('.chat-message-why-eyebrow')).not.toBeNull();
      expect(msg.querySelector('.chat-message-content.markdown-body.prose')).toHaveTextContent('To rigorously assess');
      expect(msg.querySelector('[aria-live], [role="status"]')).toBeNull();
      expect(screen.queryByText('Thinking it over')).toBeNull(); // the indicator gives way to the prose
      expect(container.textContent).not.toContain('{');
    });

    it('a finished reply is not aria-busy', () => {
      mockChatStoreState = { activeChat: makeChat({ transcript: [
        { id: 'm1', speaker: 'accelerationist', content: 'Done.', taxonomy_refs: [], timestamp: '2026-01-01T00:00:01Z' },
      ] }) };
      const { container } = render(<ChatWorkspace />);
      expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    });
  });

  describe('Details button for the Session panel on a narrow screen (t/2490)', () => {
    it('opens and closes the Session panel (Session ID and Copy), reporting aria-expanded', async () => {
      mockChatStoreState = { activeChat: makeChat({ id: 'sess-abc' }) };
      render(<ChatWorkspace />);
      const btn = screen.getByRole('button', { name: 'Details' });
      const panel = document.getElementById('chat-session-panel') as HTMLElement;
      expect(btn).toHaveAttribute('aria-controls', 'chat-session-panel');
      expect(btn).toHaveAttribute('aria-expanded', 'false');
      expect(panel).not.toHaveClass('chat-session-panel-open');
      // the owner's Session ID and Copy are in the panel the button controls
      expect(panel).toHaveTextContent('sess-abc');
      expect(panel.querySelector('button[aria-label="Copy session ID"]')).not.toBeNull();
      await userEvent.click(btn);
      expect(btn).toHaveAttribute('aria-expanded', 'true');
      expect(panel).toHaveClass('chat-session-panel-open');
      await userEvent.click(btn);
      expect(btn).toHaveAttribute('aria-expanded', 'false');
      expect(panel).not.toHaveClass('chat-session-panel-open');
    });

    it('starts closed again when the active chat changes', async () => {
      mockChatStoreState = { activeChat: makeChat({ id: 'chat-A' }) };
      const { rerender } = render(<ChatWorkspace />);
      await userEvent.click(screen.getByRole('button', { name: 'Details' }));
      expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'true');
      mockChatStoreState = { activeChat: makeChat({ id: 'chat-B' }) };
      rerender(<ChatWorkspace />);
      expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'false');
    });
  });
});

// t/2505 (Design): the phone export menu must not run off the screen. jsdom has no layout, so this pins the rule that moves it:
// below 768px the menu is anchored to the Export button's LEFT edge (the button leads the header's action row) and capped to the viewport.
describe('phone export menu anchoring (t/2505)', () => {
  it('has a max-width 767px rule that left-anchors .chat-export-menu and caps its width', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/components/chat/ChatWorkspace.css'), 'utf-8');
    const phoneBlock = css.match(/@media \(max-width: 767px\) \{\s*\.chat-export-menu \{([^}]*)\}/);
    expect(phoneBlock, 'a phone block for .chat-export-menu').not.toBeNull();
    expect(phoneBlock![1]).toMatch(/left:\s*0/);
    expect(phoneBlock![1]).toMatch(/right:\s*auto/);
    expect(phoneBlock![1]).toMatch(/max-width:\s*calc\(100vw/);
  });
});

// t/3678: a repeat share is the server's duplicate refusal; the workspace shows the line the desktop
// already uses for it, and keeps printing the raw message for anything else.
describe('chat share duplicate refusal (t/3678)', () => {
  it('shows the already-shared line on a duplicate submission', async () => {
    mockChatStoreState = { activeChat: makeChat() };
    mockSubmitToCommunity.mockRejectedValue(Object.assign(new Error('Submit failed'), { httpStatus: 409, problem: '{"code":"already-submitted"}' }));
    render(<ChatWorkspace />);
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByText('Already shared to the community.')).toBeInTheDocument();
    expect(screen.queryByText(/Submit failed/)).toBeNull();
  });

  it('still shows Failed: <message> for an unrelated error', async () => {
    mockChatStoreState = { activeChat: makeChat() };
    mockSubmitToCommunity.mockRejectedValue(new Error('Submit failed'));
    render(<ChatWorkspace />);
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByText('Failed: Submit failed')).toBeInTheDocument();
  });
});
