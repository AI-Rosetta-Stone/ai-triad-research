// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockApi, mockRecord, mockGetLabelForId, taxonomyNodes } = vi.hoisted(() => {
  const mockRecord = vi.fn();
  // t/4675: default to "every id resolves" so existing parseChatResponse fixtures (whose ids
  // are arbitrary test strings, not real taxonomy ids) keep passing; tests for the drop-on-
  // unresolved-id behavior override this per-test with mockImplementationOnce/mockReturnValueOnce.
  const mockGetLabelForId = vi.fn((id: string) => (id ? 'resolved-label' : ''));
  /** Accelerationist POV nodes the mocked taxonomy store returns (t/3995 tag tests set it). */
  const taxonomyNodes: { skeptic: Array<{ id: string; pov_tags?: string[] }> } = { skeptic: [] };
  const mockApi = {
    checkAnonymousSession: vi.fn().mockResolvedValue(false),
    listChatSessions: vi.fn().mockResolvedValue([]),
    loadChatSession: vi.fn(),
    saveChatSession: vi.fn().mockResolvedValue(undefined),
    deleteChatSession: vi.fn().mockResolvedValue(undefined),
    generateText: vi.fn().mockResolvedValue({ text: JSON.stringify({ title: 'Datacenter community rules' }), servedModel: 'gemini-flash-lite-latest' }), // t/2491: the short-title draft
    setDebateTemperature: vi.fn().mockResolvedValue(undefined),
    hasApiKey: vi.fn().mockResolvedValue(true),
    startChatStream: vi.fn().mockResolvedValue('{"response":"hello","taxonomy_refs":[]}'),
    onChatStreamChunk: vi.fn().mockReturnValue(() => {}),
    trackEvent: vi.fn(),
    // t/348: per-turn relevance and statements. Scores follow fixture order (best first).
    computeQueryEmbedding: vi.fn().mockResolvedValue({ vector: [0.1, 0.2] }),
    fetchRelevantNodes: vi.fn(async () => ({
      povNodes: (taxonomyNodes.skeptic as { id: string }[]).map((n, i) => ({ nodeId: n.id, score: 1 - i * 0.01 })),
      situationNodes: [],
    })),
    chatSyntheticStatements: vi.fn(async (p: { nodeIds: string[] }) =>
      Object.fromEntries(p.nodeIds.map(id => [id, { text: `S-${id}`, index: 0 }]))),
  };
  return { mockApi, mockRecord, mockGetLabelForId, taxonomyNodes };
});

vi.mock('@bridge', () => ({ api: mockApi }));
vi.mock('./useDebateStore/shared/modelConfig', () => ({ getCritiqueModel: (m: string) => m }));

vi.mock('./useTaxonomyStore', () => ({
  useTaxonomyStore: {
    getState: () => ({
      accelerationist: { nodes: [] },
      safetyist: { nodes: [] },
      skeptic: { nodes: taxonomyNodes.skeptic },
      situations: { nodes: [] },
      grower: null, // t/3508: another topic's camp, not loaded yet
      aiBackend: 'gemini',
      geminiModel: 'gemini-flash-lite-latest',
      getLabelForId: mockGetLabelForId,
    }),
  },
  MODELS_BY_BACKEND: { gemini: [{ value: 'gemini-flash-lite-latest', label: 'Flash Lite' }] },
  getStoredModel: () => 'gemini-flash-lite-latest',
  backendForModel: () => 'gemini',
}));

vi.mock('../utils/taxonomyContext', () => ({
  formatTaxonomyContext: vi.fn().mockReturnValue('mock-taxonomy-context'),
}));

vi.mock('../utils/errorMessages', () => ({
  mapErrorToUserMessage: (err: unknown) => err instanceof Error ? err.message : String(err),
}));

vi.mock('../prompts/chat', () => ({
  chatSystemPrompt: vi.fn().mockReturnValue('system-prompt'),
  chatOpeningPrompt: vi.fn().mockReturnValue('opening-prompt'),
  chatContinuationPrompt: vi.fn().mockReturnValue('continuation-prompt'),
  CHAT_MODE_TEMPERATURE: { brainstorm: 0.9, inform: 0.3, decide: 0.5 },
}));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord }),
}));

import { useChatStore, parseChatResponse, chatTagSelection, chatSoul } from './useChatStore';
import { chatSystemPrompt } from '../prompts/chat';
import { POVER_INFO } from '@lib/debate/poverInfo';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../topic/documentTopic';
import skepticCritical from '@lib/debate/soul-docs/skeptic.critical.soul.json';
import { formatTaxonomyContext } from '../utils/taxonomyContext';

function makeChatSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'chat-1',
    title: 'Test Chat',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    mode: 'brainstorm',
    topic: 'Test topic',
    pover: 'accelerationist',
    transcript: [],
    ...overrides,
  };
}

describe('useChatStore', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  beforeEach(() => {
    useChatStore.setState({
      sessions: [],
      sessionsLoading: false,
      activeChatId: null,
      activeChat: null,
      chatLoading: false,
      chatGenerating: false,
      chatError: null,
      chatStreamingText: null,
      chatActivity: null,
      chatModel: null,
    });
  });

  describe('loadChat', () => {
    it('sets activeChatId and activeChat from loaded session', async () => {
      const session = makeChatSession({ id: 'chat-42' });
      mockApi.loadChatSession.mockResolvedValueOnce(session);

      await useChatStore.getState().loadChat('chat-42');

      const state = useChatStore.getState();
      expect(state.activeChatId).toBe('chat-42');
      expect(state.activeChat).toEqual(session);
      expect(state.chatLoading).toBe(false);
    });

    it('clears chatGenerating when loading a new chat', async () => {
      useChatStore.setState({ chatGenerating: true });
      const session = makeChatSession({ id: 'chat-new' });
      mockApi.loadChatSession.mockResolvedValueOnce(session);

      await useChatStore.getState().loadChat('chat-new');

      expect(useChatStore.getState().chatGenerating).toBe(false);
    });

    it('sets chatModel from session', async () => {
      const session = makeChatSession({ id: 'chat-m', chat_model: 'gemini-2.5-flash' });
      mockApi.loadChatSession.mockResolvedValueOnce(session);

      await useChatStore.getState().loadChat('chat-m');

      expect(useChatStore.getState().chatModel).toBe('gemini-2.5-flash');
    });

    it('sets chatModel to null when session has no custom model', async () => {
      useChatStore.setState({ chatModel: 'old-model' });
      const session = makeChatSession({ id: 'chat-default' });
      mockApi.loadChatSession.mockResolvedValueOnce(session);

      await useChatStore.getState().loadChat('chat-default');

      expect(useChatStore.getState().chatModel).toBeNull();
    });

    it('records error and sets chatError on failure', async () => {
      mockApi.loadChatSession.mockRejectedValueOnce(new Error('not found'));

      await useChatStore.getState().loadChat('bad-id');

      const state = useChatStore.getState();
      expect(state.chatError).toContain('Failed to load chat');
      expect(state.chatLoading).toBe(false);
      expect(state.activeChatId).toBeNull();
    });
  });

  describe('createChat', () => {
    it('creates a session, saves it, and returns the id', async () => {
      mockApi.listChatSessions.mockResolvedValueOnce([]);

      const id = await useChatStore.getState().createChat('brainstorm', 'accelerationist', 'My topic');

      expect(id).toBeTruthy();
      expect(mockApi.saveChatSession).toHaveBeenCalledOnce();
      const saved = mockApi.saveChatSession.mock.calls[0][0];
      expect(saved.id).toBe(id);
      expect(saved.mode).toBe('brainstorm');
      expect(saved.pover).toBe('accelerationist');
      expect(saved.topic).toBe('My topic');
      expect(saved.transcript).toEqual([]);
    });

    // t/2491: the title is the FULL topic (the 57-character cut is gone); the AI short title is a separate, optional field drafted after creation.
    it('keeps the full topic as the title, with no hard cut and no short title yet', async () => {
      mockApi.listChatSessions.mockResolvedValueOnce([]);
      const longTopic = 'What requirements should communities place on datacenters, and who decides? '.repeat(3).trim();

      await useChatStore.getState().createChat('inform', 'safetyist', longTopic);

      const saved = mockApi.saveChatSession.mock.calls[0][0];
      expect(saved.title).toBe(longTopic);
      expect(saved.title).not.toContain('...');
      expect('short_title' in saved).toBe(false);
      expect('title_provenance' in saved).toBe(false);
    });

    describe('AI short title (t/2491)', () => {
      const LONG = 'What requirements should communities place on datacenters, and who decides what counts as enough?';
      const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5)); };
      const lastSaved = () => mockApi.saveChatSession.mock.calls.at(-1)![0];

      beforeEach(() => { mockApi.generateText.mockClear(); mockRecord.mockClear(); });

      it('drafts a short title for a long topic and stores it with its provenance and model; title and updated_at stay', async () => {
        mockApi.listChatSessions.mockResolvedValue([]);
        const id = await useChatStore.getState().createChat('inform', 'safetyist', LONG);
        const created = mockApi.saveChatSession.mock.calls[0][0];
        mockApi.loadChatSession.mockResolvedValue(created);
        await settle();
        expect(mockApi.generateText).toHaveBeenCalledOnce();
        const saved = lastSaved();
        expect(saved.id).toBe(id);
        expect(saved).toMatchObject({ title: LONG, short_title: 'Datacenter community rules', title_provenance: 'ai-drafted', title_model: 'gemini-flash-lite-latest' });
        expect(saved.updated_at).toBe(created.updated_at);
      });

      it('a topic of 48 characters or fewer makes no call and gets no short title', async () => {
        mockApi.listChatSessions.mockResolvedValue([]);
        await useChatStore.getState().createChat('inform', 'safetyist', 'x'.repeat(48));
        await settle();
        expect(mockApi.generateText).not.toHaveBeenCalled();
        expect(mockApi.saveChatSession).toHaveBeenCalledOnce();
      });

      it('a failed call never fails or delays creation: createChat resolves, short_title stays unset, a WARN is recorded', async () => {
        mockApi.listChatSessions.mockResolvedValue([]);
        mockApi.generateText.mockRejectedValue(new Error('429'));
        const id = await useChatStore.getState().createChat('inform', 'safetyist', LONG);
        expect(id).toBeTruthy();
        await settle();
        expect(mockApi.saveChatSession).toHaveBeenCalledOnce();           // no second save: nothing stored
        expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'chat-store', level: 'warn' }));
        mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ title: 'Datacenter community rules' }) });
      });

      it('a rename that lands while the draft is out wins: the draft is dropped', async () => {
        mockApi.listChatSessions.mockResolvedValue([]);
        let release!: (v: { text: string }) => void;
        mockApi.generateText.mockImplementationOnce(() => new Promise((r) => { release = r; }));
        const id = await useChatStore.getState().createChat('inform', 'safetyist', LONG);
        const created = mockApi.saveChatSession.mock.calls[0][0];
        mockApi.loadChatSession.mockResolvedValue({ ...created, title: 'My own name', short_title: 'My own name', title_provenance: 'human-edited' });
        await settle();                                                   // the draft call is out
        release({ text: JSON.stringify({ title: 'Datacenter community rules' }) });
        await settle();
        expect(id).toBe(created.id);
        expect(mockApi.saveChatSession).toHaveBeenCalledOnce();           // only the creation save
      });
    });

    describe('renameChat (t/2491)', () => {
      it('a person\'s rename sets the title and a human-edited short title, and drops the drafter model', async () => {
        const chat = { id: 'c1', title: 'Full topic', topic: 'Full topic', short_title: 'AI title', title_provenance: 'ai-drafted', title_model: 'm', updated_at: 'old', transcript: [] };
        mockApi.loadChatSession.mockResolvedValue(chat);
        useChatStore.setState({ activeChat: null, sessions: [{ id: 'c1', title: 'Full topic' } as never] });
        await useChatStore.getState().renameChat('c1', 'My name');
        const saved = mockApi.saveChatSession.mock.calls.at(-1)![0];
        expect(saved).toMatchObject({ title: 'My name', short_title: 'My name', title_provenance: 'human-edited' });
        expect('title_model' in saved).toBe(false);
        expect(useChatStore.getState().sessions[0]).toMatchObject({ title: 'My name', short_title: 'My name', title_provenance: 'human-edited' });
      });
    });

    // t/4774: temperature is chosen from the shared ModelPicker's slider at creation.
    it('stores the chosen temperature on the session', async () => {
      mockApi.listChatSessions.mockResolvedValueOnce([]);
      await useChatStore.getState().createChat('brainstorm', 'accelerationist', 'T', undefined, undefined, 1.5);
      const saved = mockApi.saveChatSession.mock.calls[0][0];
      expect(saved.temperature).toBe(1.5);
    });

    it('omits temperature (absent, not undefined-valued) when not provided — old-shaped sessions serialize as before', async () => {
      mockApi.listChatSessions.mockResolvedValueOnce([]);
      await useChatStore.getState().createChat('brainstorm', 'accelerationist', 'T');
      const saved = mockApi.saveChatSession.mock.calls[0][0];
      expect('temperature' in saved).toBe(false);
    });
  });

  // t/4774: temperature is new for chat — was fixed per mode (CHAT_MODE_TEMPERATURE), now an
  // optional per-session override that both generation call sites must respect.
  describe('temperature (t/4774)', () => {
    it('generateOpening uses the chat\'s stored temperature over the mode default', async () => {
      useChatStore.setState({ activeChat: makeChatSession({ mode: 'brainstorm', temperature: 1.7 }) as never });
      await useChatStore.getState().generateOpening();
      expect(mockApi.startChatStream.mock.calls[0][3]).toBe(1.7);
    });

    it('generateOpening falls back to the mode default when temperature is absent (old chat, AC4)', async () => {
      useChatStore.setState({ activeChat: makeChatSession({ mode: 'brainstorm' }) as never });
      await useChatStore.getState().generateOpening();
      expect(mockApi.startChatStream.mock.calls[0][3]).toBe(0.9); // CHAT_MODE_TEMPERATURE.brainstorm (mocked)
    });

    it('sendMessage uses the chat\'s stored temperature over the mode default', async () => {
      useChatStore.setState({
        activeChat: makeChatSession({
          mode: 'decide',
          temperature: 0.1,
          transcript: [{ id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'accelerationist', content: 'Opening', taxonomy_refs: [] }],
        }) as never,
      });
      await useChatStore.getState().sendMessage('follow-up');
      expect(mockApi.startChatStream.mock.calls[0][3]).toBe(0.1);
    });

    it('sendMessage falls back to the mode default when temperature is absent (old chat, AC4)', async () => {
      useChatStore.setState({
        activeChat: makeChatSession({
          mode: 'decide',
          transcript: [{ id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'accelerationist', content: 'Opening', taxonomy_refs: [] }],
        }) as never,
      });
      await useChatStore.getState().sendMessage('follow-up');
      expect(mockApi.startChatStream.mock.calls[0][3]).toBe(0.5); // CHAT_MODE_TEMPERATURE.decide (mocked)
    });
  });

  // t/3995: a chat can carry one POV tag (spec §2). Scope sends only tagged nodes; Prioritize is recorded
  // and, until formatTaxonomyContext orders by tag (t/3996), sends every node with a WARN.
  // t/3995 part 2: the tag soul REPLACES the POV soul as the chat persona (spec section 1). Uses the real
  // skeptic.critical soul file through tagSoulRegistry, so registry/file drift fails here.
  describe('tag soul persona (t/3995)', () => {
    const SKEPTIC_CRITICAL = { pover: 'skeptic', pov_tag: 'critical', tag_mode: 'prioritize' };
    const sentPersonality = () => vi.mocked(chatSystemPrompt).mock.calls.map(c => c[2]);
    const sentLabel = () => vi.mocked(chatSystemPrompt).mock.calls.map(c => c[0]);

    it('the fixture is a real difference: tag and base personalities differ', () => {
      expect(skepticCritical.personality).not.toBe(POVER_INFO.skeptic.personality);
    });

    it('a tagged chat opens as the tag soul, keeping the base label', async () => {
      useChatStore.setState({ activeChat: makeChatSession(SKEPTIC_CRITICAL) as never });
      await useChatStore.getState().generateOpening();
      expect(sentPersonality()).toEqual([skepticCritical.personality]);
      expect(sentLabel()).toEqual([POVER_INFO.skeptic.label]);
    });

    it('follow-up turns of a tagged chat use the tag soul too', async () => {
      useChatStore.setState({
        activeChat: makeChatSession({
          ...SKEPTIC_CRITICAL,
          transcript: [{ id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'skeptic', content: 'Opening', taxonomy_refs: [] }],
        }) as never,
      });
      await useChatStore.getState().sendMessage('follow-up');
      expect(sentPersonality()).toEqual([skepticCritical.personality]);
    });

    it('an untagged chat speaks as the base soul, as before', async () => {
      useChatStore.setState({ activeChat: makeChatSession({ pover: 'skeptic' }) as never });
      await useChatStore.getState().generateOpening();
      expect(sentPersonality()).toEqual([POVER_INFO.skeptic.personality]);
    });

    it('a tag with no soul fails the opening loudly instead of using the base voice', async () => {
      useChatStore.setState({ activeChat: makeChatSession({ pover: 'skeptic', pov_tag: 'no-such-tag', tag_mode: 'scope' }) as never });
      await useChatStore.getState().generateOpening();
      expect(chatSystemPrompt).not.toHaveBeenCalled();
      expect(useChatStore.getState().chatError).toMatch(/Failed to start conversation/);
    });

    it('chatSoul resolves base and tag souls', () => {
      expect(chatSoul({ pover: 'skeptic' })).toBe(POVER_INFO.skeptic);
      expect(chatSoul({ pover: 'skeptic', pov_tag: 'critical', tag_mode: 'scope' }).personality).toBe(skepticCritical.personality);
    });
  });

  describe('POV tag (t/3995)', () => {
    const NODES = [
      { id: 'skp-beliefs-001', category: 'Beliefs', pov_tags: ['critical'] },
      { id: 'skp-beliefs-002', category: 'Beliefs' },
      { id: 'skp-desires-001', category: 'Desires', pov_tags: ['critical', 'other'] },
    ];
    const sentNodeIds = () => vi.mocked(formatTaxonomyContext).mock.calls.map(c => c[0].povNodes.map(n => n.id));
    const tagWarns = () => mockRecord.mock.calls.filter(([e]) => e.component === 'chat-store' && e.level === 'warn' && /tag/i.test(e.message));
    const opening = async (tag: Record<string, unknown>) => {
      useChatStore.setState({ activeChat: makeChatSession({ pover: 'skeptic', ...tag }) as never });
      await useChatStore.getState().generateOpening();
    };
    beforeEach(() => { taxonomyNodes.skeptic = NODES; });
    afterEach(() => { taxonomyNodes.skeptic = []; });

    it('createChat stores the tag on the session', async () => {
      await useChatStore.getState().createChat('inform', 'skeptic', 'T', undefined, { pov_tag: 'critical', tag_mode: 'scope' });
      const saved = mockApi.saveChatSession.mock.calls[0][0];
      expect(saved.pov_tag).toBe('critical');
      expect(saved.tag_mode).toBe('scope');
    });

    it('createChat without a tag leaves both fields absent (untagged sessions serialize as before)', async () => {
      await useChatStore.getState().createChat('inform', 'accelerationist', 'T');
      const saved = mockApi.saveChatSession.mock.calls[0][0];
      expect(saved).not.toHaveProperty('pov_tag');
      expect(saved).not.toHaveProperty('tag_mode');
    });

    it('the opening of a Scope chat is given only the tagged nodes', async () => {
      await opening({ pov_tag: 'critical', tag_mode: 'scope' });
      expect(sentNodeIds()).toEqual([['skp-beliefs-001', 'skp-desires-001']]);
    });

    it('follow-up turns of a Scope chat are scoped too', async () => {
      useChatStore.setState({
        activeChat: makeChatSession({
          pover: 'skeptic', pov_tag: 'critical', tag_mode: 'scope',
          transcript: [{ id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'skeptic', content: 'Opening', taxonomy_refs: [] }],
        }) as never,
      });
      await useChatStore.getState().sendMessage('follow-up');
      expect(sentNodeIds()).toEqual([['skp-beliefs-001', 'skp-desires-001']]);
    });

    it('an untagged chat is given every node, with no tag WARN', async () => {
      await opening({});
      expect(sentNodeIds()).toEqual([NODES.map(n => n.id)]);
      expect(tagWarns()).toHaveLength(0);
    });

    it('a Scope chat below the tag minimum WARNs and stays scoped, never widening (TL t/3957#7 B(b))', async () => {
      await opening({ pov_tag: 'critical', tag_mode: 'scope' }); // 2 tagged < minimum 5
      expect(sentNodeIds()).toEqual([['skp-beliefs-001', 'skp-desires-001']]);
      expect(tagWarns()).toHaveLength(1);
      expect(tagWarns()[0][0].data).toMatchObject({ tag: 'critical', in_scope: 2, excluded: 1 });
    });

    it('a Scope chat at or above the minimum does not WARN', async () => {
      taxonomyNodes.skeptic = Array.from({ length: 6 }, (_, i) => ({ id: `skp-beliefs-00${i}`, category: 'Beliefs', pov_tags: i < 5 ? ['critical'] : [] }));
      await opening({ pov_tag: 'critical', tag_mode: 'scope' });
      expect(sentNodeIds()[0]).toHaveLength(5);
      expect(tagWarns()).toHaveLength(0);
    });

    // t/3995 part 3: Prioritize keeps every node and hands formatTaxonomyContext the tagged ids, which it
    // sorts first and marks ▲ (t/3996; the ordering itself is tested in lib/debate/taxonomyContext.test.ts).
    const sentTagSelection = () => vi.mocked(formatTaxonomyContext).mock.calls.map(c => c[3]?.tagSelection);

    it('a Prioritize chat gets every node, with its tagged ids passed to the formatter', async () => {
      await opening({ pov_tag: 'critical', tag_mode: 'prioritize' });
      expect([...sentNodeIds()[0]].sort()).toEqual(NODES.map(n => n.id).sort());
      const sel = sentTagSelection()[0];
      expect(sel?.mode).toBe('prioritize');
      expect([...(sel?.taggedIds ?? [])].sort()).toEqual(['skp-beliefs-001', 'skp-desires-001']);
      expect(tagWarns()).toHaveLength(0);
    });

    it('follow-up turns of a Prioritize chat pass the tagged ids too', async () => {
      useChatStore.setState({
        activeChat: makeChatSession({
          pover: 'skeptic', pov_tag: 'critical', tag_mode: 'prioritize',
          transcript: [{ id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'skeptic', content: 'Opening', taxonomy_refs: [] }],
        }) as never,
      });
      await useChatStore.getState().sendMessage('follow-up');
      expect([...(sentTagSelection()[0]?.taggedIds ?? [])].sort()).toEqual(['skp-beliefs-001', 'skp-desires-001']);
    });

    it('untagged and Scope chats pass no tagSelection (Scope is narrowed before formatting)', async () => {
      await opening({});
      await opening({ pov_tag: 'critical', tag_mode: 'scope' });
      expect(sentTagSelection()).toEqual([undefined, undefined]);
    });

    it('a Prioritize chat whose tag no longer matches any node WARNs and still sends every node', async () => {
      taxonomyNodes.skeptic = [{ id: 'skp-beliefs-009', category: 'Beliefs' }];
      await opening({ pov_tag: 'critical', tag_mode: 'prioritize' });
      expect(sentNodeIds()).toEqual([['skp-beliefs-009']]);
      expect(tagWarns()).toHaveLength(1);
      expect(tagWarns()[0][0].message).toMatch(/no tagged nodes left/);
    });

    it('chatTagSelection needs both fields', () => {
      expect(chatTagSelection({ pov_tag: 'x', tag_mode: 'prioritize' })).toEqual({ tag: 'x', mode: 'prioritize' });
      expect(chatTagSelection({ pov_tag: 'x' })).toBeUndefined();
      expect(chatTagSelection({ tag_mode: 'scope' })).toBeUndefined();
      expect(chatTagSelection({})).toBeUndefined();
    });
  });

  describe('deleteChat', () => {
    it('clears activeChat if deleting the active session', async () => {
      useChatStore.setState({
        activeChatId: 'chat-del',
        activeChat: makeChatSession({ id: 'chat-del' }) as never,
        chatModel: 'some-model',
      });
      mockApi.listChatSessions.mockResolvedValueOnce([]);

      await useChatStore.getState().deleteChat('chat-del');

      const state = useChatStore.getState();
      expect(state.activeChatId).toBeNull();
      expect(state.activeChat).toBeNull();
      expect(state.chatModel).toBeNull();
    });

    it('preserves activeChat when deleting a different session', async () => {
      useChatStore.setState({
        activeChatId: 'chat-keep',
        activeChat: makeChatSession({ id: 'chat-keep' }) as never,
      });
      mockApi.listChatSessions.mockResolvedValueOnce([]);

      await useChatStore.getState().deleteChat('chat-other');

      expect(useChatStore.getState().activeChatId).toBe('chat-keep');
    });

    // t/93: it used to swallow this, so ChatTab's bulk dialog counted a failed delete as a success.
    it('a failed delete rejects, records the error and sets chatError', async () => {
      useChatStore.setState({ chatError: null, activeChatId: 'chat-x', activeChat: makeChatSession({ id: 'chat-x' }) as never });
      mockRecord.mockClear();
      mockApi.deleteChatSession.mockRejectedValueOnce(new Error('HTTP 500'));

      await expect(useChatStore.getState().deleteChat('chat-x')).rejects.toThrow('HTTP 500');

      expect(useChatStore.getState().chatError).toContain('Failed to delete chat');
      expect(useChatStore.getState().activeChatId).toBe('chat-x');
      expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', message: 'Failed to delete chat session' }));
    });

    it('a refresh failure after a successful delete WARNs and resolves (the chat is gone)', async () => {
      useChatStore.setState({ chatError: null, activeChatId: 'chat-y', activeChat: makeChatSession({ id: 'chat-y' }) as never });
      mockRecord.mockClear();
      mockApi.listChatSessions.mockRejectedValueOnce(new Error('timeout'));

      await expect(useChatStore.getState().deleteChat('chat-y')).resolves.toBeUndefined();

      expect(useChatStore.getState().activeChatId).toBeNull();
      expect(useChatStore.getState().chatError).toBeNull();
      expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('refreshing the session list failed') }));
    });
  });

  describe('duplicate request guard (t/1453)', () => {
    it('sendMessage is a no-op when chatGenerating is already true', async () => {
      useChatStore.setState({
        activeChat: makeChatSession({ transcript: [{ id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'ai', content: 'hi', taxonomy_refs: [] }] }) as never,
        chatGenerating: true,
      });

      await useChatStore.getState().sendMessage('duplicate request');

      expect(mockApi.startChatStream).not.toHaveBeenCalled();
    });

    it('generateOpening is a no-op when chatGenerating is already true', async () => {
      useChatStore.setState({
        activeChat: makeChatSession() as never,
        chatGenerating: true,
      });

      await useChatStore.getState().generateOpening();

      expect(mockApi.startChatStream).not.toHaveBeenCalled();
    });
  });

  describe('streaming (t/2251)', () => {
    // t/2484 (Quality #7829): the raw buffer belongs to one reply; the next turn must not stream with the previous reply's text in front.
    it('a second turn starts from an empty raw buffer, not from the previous reply', async () => {
      let chunkCb: ((chunk: string) => void) | null = null;
      const turn = (chunks: string[], seen: Array<{ raw: string; text: string | null }>) => {
        mockApi.onChatStreamChunk.mockImplementationOnce((cb: (chunk: string) => void) => { chunkCb = cb; return () => { chunkCb = null; }; });
        mockApi.startChatStream.mockImplementationOnce(async () => {
          for (const c of chunks) { chunkCb?.(c); seen.push({ raw: useChatStore.getState().chatStreamingRaw, text: useChatStore.getState().chatStreamingText }); }
          return chunks.join('');
        });
      };
      const first: Array<{ raw: string; text: string | null }> = [];
      const second: Array<{ raw: string; text: string | null }> = [];
      turn(['{"response":"First ', 'reply","taxonomy_refs":[]}'], first);
      turn(['{"response":"Second ', 'reply","taxonomy_refs":[]}'], second);
      mockApi.listChatSessions.mockResolvedValue([]);
      useChatStore.setState({
        activeChat: makeChatSession({ transcript: [{ id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'accelerationist', content: 'Opening', taxonomy_refs: [] }] }) as never,
      });

      await useChatStore.getState().sendMessage('one');
      expect(first[1].text).toBe('First reply');
      await useChatStore.getState().sendMessage('two');
      expect(second[0].raw).toBe('{"response":"Second '); // only the new chunk
      expect(second[1].text).toBe('Second reply');
      expect(second[1].text).not.toContain('First');
      expect(useChatStore.getState().chatStreamingRaw).toBe(''); // and it is cleared when the stream ends
    });

    it('transcript entry content equals concatenated stream chunks', async () => {
      const chunks = ['Hello', ', ', 'world', '!'];
      let chunkCb: ((chunk: string) => void) | null = null;

      mockApi.onChatStreamChunk.mockImplementationOnce((cb: (chunk: string) => void) => {
        chunkCb = cb;
        return () => { chunkCb = null; };
      });
      mockApi.startChatStream.mockImplementationOnce(async () => {
        chunks.forEach(c => chunkCb?.(c));
        return chunks.join('');
      });
      mockApi.listChatSessions.mockResolvedValueOnce([]);

      useChatStore.setState({
        activeChat: makeChatSession({
          transcript: [{ id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'accelerationist', content: 'Opening', taxonomy_refs: [] }],
        }) as never,
      });

      await useChatStore.getState().sendMessage('follow-up');

      const state = useChatStore.getState();
      const lastEntry = state.activeChat!.transcript[state.activeChat!.transcript.length - 1];
      expect(lastEntry.content).toBe(chunks.join(''));
      expect(state.chatStreamingText).toBeNull();
      expect(state.chatGenerating).toBe(false);
    });

    it('chatStreamingText is cleared on error', async () => {
      mockApi.onChatStreamChunk.mockImplementationOnce((cb: (chunk: string) => void) => {
        cb('partial');
        return () => {};
      });
      mockApi.startChatStream.mockRejectedValueOnce(new Error('stream failed'));
      mockApi.listChatSessions.mockResolvedValue([]);

      useChatStore.setState({
        activeChat: makeChatSession({
          transcript: [{ id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'accelerationist', content: 'Hi', taxonomy_refs: [] }],
        }) as never,
      });

      await useChatStore.getState().sendMessage('test');

      const state = useChatStore.getState();
      expect(state.chatStreamingText).toBeNull();
      expect(state.chatError).toContain('Response failed');
    });

    it('deletes the pre-saved empty session when the opening fails (t/2491)', async () => {
      mockApi.startChatStream.mockRejectedValueOnce(new Error('opening failed'));
      mockApi.deleteChatSession.mockClear();

      useChatStore.setState({
        activeChat: makeChatSession({ id: 'empty-1', transcript: [] }) as never,
      });

      await useChatStore.getState().generateOpening();

      // The empty session is cleaned from storage rather than left stale.
      expect(mockApi.deleteChatSession).toHaveBeenCalledWith('empty-1');
      const state = useChatStore.getState();
      expect(state.chatError).toContain('Failed to start conversation');
      expect(state.chatGenerating).toBe(false);
    });
  });

  // t/2453 — reasoning models (DeepSeek/Groq) prepend <think>…</think> before their
  // JSON; those blocks must never reach user-visible content via any fallback path.
  describe('parseChatResponse — strips reasoning <think> blocks (t/2453)', () => {
    const THINK = '<think>internal chain of thought\nspanning lines</think>';

    it('strips the think block on the JSON-parse-failure fallback', () => {
      const r = parseChatResponse(THINK + 'plain prose, not JSON');
      expect(r.response).toBe('plain prose, not JSON');
      expect(r.response).not.toMatch(/<think/i);
      expect(r.taxonomyRefs).toEqual([]);
    });

    it('parses JSON that is prefixed by a think block', () => {
      const r = parseChatResponse(THINK + '{"response":"hi","taxonomy_refs":[{"node_id":"acc-B-001","relevance":"x"}]}');
      expect(r.response).toBe('hi');
      expect(r.taxonomyRefs).toEqual([{ node_id: 'acc-B-001', relevance: 'x' }]);
    });

    it('strips the think block when parsed JSON has no response field (raw-text fallback)', () => {
      const r = parseChatResponse(THINK + '{"taxonomy_refs":[]}');
      expect(r.response).not.toMatch(/<think/i);
      expect(r.response).toBe('{"taxonomy_refs":[]}');
    });

    it('handles the <thinking> variant, case-insensitively', () => {
      expect(parseChatResponse('<THINKING>x</THINKING>done').response).toBe('done');
    });

    it('leaves think-free responses unchanged', () => {
      expect(parseChatResponse('{"response":"ok"}').response).toBe('ok');
      expect(parseChatResponse('just text').response).toBe('just text');
    });
  });

  // t/4675 — the model sometimes returns a label-slugged id instead of the real taxonomy id;
  // drop any ref whose id doesn't resolve, mirroring lib/debate/inquirySynthesis.ts's
  // resolveNodeRefs, so an unresolvable ref never reaches the UI as a permanent "not found".
  describe('parseChatResponse — drops unresolvable taxonomy ids (t/4675)', () => {
    beforeEach(() => {
      mockRecord.mockClear();
    });

    afterEach(() => {
      // Restore the suite-wide "every id resolves" default other describe blocks rely on.
      mockGetLabelForId.mockImplementation((id: string) => (id ? 'resolved-label' : ''));
    });

    it("keeps a ref to another topic's camp that has not loaded yet (t/3508)", () => {
      resetDocumentTopicForTests();
      bindDocumentTopic({ ...BUILTIN_AI_CONTEXT, id: 'tidal-power', campKeys: ['grower'], camps: [{ ...BUILTIN_AI_CONTEXT.camps[0]!, key: 'grower', nodePrefix: 'grw-' }] } as typeof BUILTIN_AI_CONTEXT);
      mockGetLabelForId.mockReturnValue('');
      try {
        const r = parseChatResponse('{"response":"hi","taxonomy_refs":[{"node_id":"grw-beliefs-001","relevance":"x"}]}');
        expect(r.taxonomyRefs).toEqual([{ node_id: 'grw-beliefs-001', relevance: 'x' }]);
      } finally {
        resetDocumentTopicForTests();
        bindDocumentTopic(BUILTIN_AI_CONTEXT);
      }
    });

    it('keeps a ref whose id resolves', () => {
      mockGetLabelForId.mockReturnValue('Ensuring AI Alignment and Control');
      const r = parseChatResponse('{"response":"hi","taxonomy_refs":[{"node_id":"sit-153","relevance":"x"}]}');
      expect(r.taxonomyRefs).toEqual([{ node_id: 'sit-153', relevance: 'x' }]);
    });

    it('drops a ref whose id does not resolve, and WARNs', () => {
      mockGetLabelForId.mockReturnValue('');
      const r = parseChatResponse(
        '{"response":"hi","taxonomy_refs":[{"node_id":"sit-153-ensuring-ai-alignment-and-control","relevance":"x"}]}',
      );
      expect(r.taxonomyRefs).toEqual([]);
      const rec = mockRecord.mock.calls.map(c => c[0]).find((r2: { message?: string }) => r2.message?.includes('unresolvable taxonomy id'));
      expect(rec).toBeTruthy();
      expect(rec.level).toBe('warn');
      expect(rec.message).toContain('sit-153-ensuring-ai-alignment-and-control');
    });

    it('keeps resolvable refs and drops unresolvable ones from the same response', () => {
      mockGetLabelForId.mockImplementation((id: string) => (id === 'acc-beliefs-001' ? 'resolved' : ''));
      const r = parseChatResponse(
        '{"response":"hi","taxonomy_refs":[{"node_id":"acc-beliefs-001","relevance":"a"},{"node_id":"acc-beliefs-999-slug","relevance":"b"}]}',
      );
      expect(r.taxonomyRefs).toEqual([{ node_id: 'acc-beliefs-001', relevance: 'a' }]);
    });
  });

  // t/2454 — observability: emit a flight-recorder event when a <think> block is stripped,
  // so thinking-model incidents are diagnosable from a dump without a live repro.
  describe('parseChatResponse — records chat.thinking-stripped (t/2454)', () => {
    beforeEach(() => { mockRecord.mockClear(); });

    it('records chat.thinking-stripped with model + byte count when a block is stripped', () => {
      const text = '<think>reasoning</think>{"response":"hi"}';
      parseChatResponse(text, 'deepseek-r1');
      const rec = mockRecord.mock.calls.map(c => c[0]).find(r => r.type === 'chat.thinking-stripped');
      expect(rec).toBeTruthy();
      expect(rec.component).toBe('chat-store');
      expect(rec.level).toBe('debug');
      expect(rec.data.model).toBe('deepseek-r1');
      expect(rec.data.blockLength).toBe(text.length - '{"response":"hi"}'.length);
    });

    it('emits no chat.thinking-stripped record for a think-free response (no noise)', () => {
      parseChatResponse('{"response":"ok"}', 'gemini-flash');
      expect(mockRecord.mock.calls.map(c => c[0]).some(r => r.type === 'chat.thinking-stripped')).toBe(false);
    });

    it('records model as null when the model is unknown', () => {
      parseChatResponse('<think>x</think>hi');
      const rec = mockRecord.mock.calls.map(c => c[0]).find(r => r.type === 'chat.thinking-stripped');
      expect(rec.data.model).toBeNull();
    });
  });

  // t/4848: the How panel reads raw_prompt/raw_response off the saved POV entry.
  describe('sendMessage — How panel raw fields (t/4848)', () => {
    const opening = { id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'accelerationist', content: 'Opening', taxonomy_refs: [] };
    afterEach(() => { delete (mockApi as Record<string, unknown>).onChatStreamGenerationContext; });

    it('stores the raw prompt and response from the stream on the new POV entry', async () => {
      (mockApi as Record<string, unknown>).onChatStreamGenerationContext = vi.fn((cb: (c: { raw_prompt?: string; raw_response?: string }) => void) => {
        cb({ raw_prompt: 'System: s | User: follow-up', raw_response: '{"response":"hello"}' });
        return () => {};
      });
      useChatStore.setState({ activeChat: makeChatSession({ transcript: [opening] }) as never });
      await useChatStore.getState().sendMessage('follow-up');
      const last = useChatStore.getState().activeChat!.transcript.at(-1)!;
      expect(last.raw_prompt).toBe('System: s | User: follow-up');
      expect(last.raw_response).toBe('{"response":"hello"}');
    });

    it('leaves the fields absent (not empty) when the stream sends none', async () => {
      useChatStore.setState({ activeChat: makeChatSession({ transcript: [opening] }) as never });
      await useChatStore.getState().sendMessage('follow-up');
      const last = useChatStore.getState().activeChat!.transcript.at(-1)!;
      expect('raw_prompt' in last).toBe(false);
      expect('raw_response' in last).toBe(false);
    });
  });

  // t/169: the opening answer dropped rawFields, so every chat's first How panel was empty (t/165).
  describe('generateOpening — How panel raw fields (t/169)', () => {
    const raw = { raw_prompt: 'System: s | User: open', raw_response: '{"response":"hello"}' };
    const withListener = () => {
      (mockApi as Record<string, unknown>).onChatStreamGenerationContext = vi.fn((cb: (c: typeof raw) => void) => {
        cb(raw);
        return () => {};
      });
    };
    const warned = () => mockRecord.mock.calls.some(([e]) => e.level === 'warn' && /onChatStreamGenerationContext/.test(e.message));
    afterEach(() => { delete (mockApi as Record<string, unknown>).onChatStreamGenerationContext; });

    it('stores the raw prompt and response on the opening entry and saves them', async () => {
      withListener();
      useChatStore.setState({ activeChat: makeChatSession() as never });
      await useChatStore.getState().generateOpening();
      const opening = useChatStore.getState().activeChat!.transcript[0];
      expect(opening).toMatchObject(raw);
      const saved = mockApi.saveChatSession.mock.calls.at(-1)![0] as { transcript: Array<Record<string, unknown>> };
      expect(saved.transcript[0]).toMatchObject(raw);
    });

    it('keeps the raw fields through a save/load round trip', async () => {
      withListener();
      useChatStore.setState({ activeChat: makeChatSession() as never });
      await useChatStore.getState().generateOpening();
      const saved = mockApi.saveChatSession.mock.calls.at(-1)![0];
      mockApi.loadChatSession.mockResolvedValueOnce(JSON.parse(JSON.stringify(saved)));
      await useChatStore.getState().loadChat('chat-1');
      expect(useChatStore.getState().activeChat!.transcript[0]).toMatchObject(raw);
    });

    it('records a WARN when the bridge has no generation-context listener, and adds no empty keys', async () => {
      useChatStore.setState({ activeChat: makeChatSession() as never });
      await useChatStore.getState().generateOpening();
      expect(warned()).toBe(true);
      const opening = useChatStore.getState().activeChat!.transcript[0];
      expect('raw_prompt' in opening).toBe(false);
    });

    it('does not WARN when the listener exists', async () => {
      withListener();
      useChatStore.setState({ activeChat: makeChatSession() as never });
      await useChatStore.getState().generateOpening();
      expect(warned()).toBe(false);
    });
  });
  describe('mode change marker (t/2450, t/2451)', () => {
    const ENTRY = { id: 'e1', timestamp: '2026-01-01T00:00:00Z', speaker: 'accelerationist', content: 'An opening statement that is long enough to count as a claim.', taxonomy_refs: [] };
    const markers = () => (useChatStore.getState().activeChat?.transcript ?? []).filter((e) => e.metadata?.kind === 'mode-change');

    it('a mode change mid-chat appends a system marker (from, to, label), saves it with the chat', async () => {
      useChatStore.setState({ activeChat: makeChatSession({ mode: 'brainstorm', transcript: [ENTRY] }) as never });
      await useChatStore.getState().changeMode('decide');
      const t = useChatStore.getState().activeChat!.transcript;
      expect(t).toHaveLength(2);
      expect(t[1]).toMatchObject({ speaker: 'system', content: 'Mode changed to Decide', metadata: { kind: 'mode-change', from: 'brainstorm', to: 'decide' } });
      expect(useChatStore.getState().activeChat!.mode).toBe('decide');
      const saved = mockApi.saveChatSession.mock.calls.at(-1)![0] as { transcript: unknown[] };
      expect(saved.transcript).toHaveLength(2);
    });

    it('no marker when the mode does not change, or when the chat is still empty (generateOpening must not be tripped)', async () => {
      useChatStore.setState({ activeChat: makeChatSession({ mode: 'brainstorm', transcript: [ENTRY] }) as never });
      await useChatStore.getState().changeMode('brainstorm');
      expect(markers()).toHaveLength(0);
      useChatStore.setState({ activeChat: makeChatSession({ mode: 'brainstorm', transcript: [] }) as never });
      await useChatStore.getState().changeMode('inform');
      expect(useChatStore.getState().activeChat!.transcript).toHaveLength(0);
      expect(useChatStore.getState().activeChat!.mode).toBe('inform');
    });

    it('the marker is never the POVer text the taxonomy selection query of the first message is built from (Quality on #7804)', async () => {
      useChatStore.setState({ activeChat: makeChatSession({ mode: 'brainstorm', transcript: [ENTRY] }) as never });
      await useChatStore.getState().changeMode('decide');
      await useChatStore.getState().sendMessage('follow-up');
      const queried = mockApi.computeQueryEmbedding.mock.calls.map((c) => String(c[0])).join(' | ');
      expect(queried).not.toContain('Mode changed to');
      expect(queried).toContain('An opening statement');
    });

    it('the marker is kept out of the prompt text and out of the prior-claims list', async () => {
      useChatStore.setState({ activeChat: makeChatSession({ mode: 'brainstorm', transcript: [ENTRY] }) as never });
      await useChatStore.getState().changeMode('decide');
      await useChatStore.getState().sendMessage('follow-up');
      const call = vi.mocked((await import('../prompts/chat')).chatContinuationPrompt).mock.calls.at(-1)!;
      expect(String(call[1])).not.toContain('Mode changed to');
      expect(String(call[1])).toContain('An opening statement');
      expect((call[2] as string[]).join(' ')).not.toContain('Mode changed to');
    });
  });
});

// t/2484: the reply streams as prose, not as the JSON envelope; the raw buffer is kept for the final parse.
describe('appendStreamingText derives the prose to display (t/2484)', () => {
  const REPLY = '{"response":"To study this:\n1. Start small.","taxonomy_refs":[{"node_id":"acc-beliefs-001","relevance":"high"}]}';

  it('shows no text (the typing indicator) until the response string starts, then the decoded prose, never braces', () => {
    useChatStore.setState({ chatStreamingText: null, chatStreamingRaw: '' });
    const seen: Array<string | null> = [];
    for (let i = 0; i < REPLY.length; i += 7) {
      useChatStore.getState().appendStreamingText(REPLY.slice(i, i + 7));
      seen.push(useChatStore.getState().chatStreamingText);
    }
    expect(seen[0]).toBeNull();
    expect(seen.every(s => s === null || !/[{}]|"response"|taxonomy_refs/.test(s))).toBe(true);
    expect(useChatStore.getState().chatStreamingText).toBe(parseChatResponse(REPLY).response);
    expect(useChatStore.getState().chatStreamingRaw).toBe(REPLY);
  });

  it('shows a plain-text reply as it is', () => {
    useChatStore.setState({ chatStreamingText: null, chatStreamingRaw: '' });
    useChatStore.getState().appendStreamingText('Plain ');
    useChatStore.getState().appendStreamingText('answer');
    expect(useChatStore.getState().chatStreamingText).toBe('Plain answer');
  });
});
