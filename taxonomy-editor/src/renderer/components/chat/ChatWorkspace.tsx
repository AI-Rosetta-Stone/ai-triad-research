// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { Fragment, useState, useRef, useEffect, useCallback, useMemo, useId } from 'react';
import type { HTMLAttributes } from 'react';
import { useChatStore } from '../../hooks/useChatStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { api, isElectronMode } from '@bridge';
import { useTopicSeats, type Seat } from '../../topic/seats';
import { useTopic } from '../../topic/TopicProvider';
import type { SpeakerId, TaxonomyRef } from '../../types/debate';
import type { ChatEntry, ChatMode } from '../../types/chat';
import { ModeChangeMarker, isModeChangeMarker } from './ModeChangeMarker';
import { CHAT_MODE_INFO } from '../../types/chat';
import { DetailPane } from '../shared/DetailPane';
import { remarkLinkifyRefs, REF_LINK_CLASS } from '../shared/refLinkifyPlugin';
import type { Pluggable } from 'unified';
import { parseEntityRefIn } from '@lib/entities/types';
import type { EntityRef } from '@lib/entities/types';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useColorizePovPlugin } from '../../utils/colorizePovPlugin';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useResizableRightPanel } from '../../hooks/useResizablePanel';
import { useUserProfile } from '../../hooks/useAuthStatus';
import { CommunityShareBanner } from '../shared/CommunityShareBanner';
import { useGeminiOnboarding } from '../../hooks/useGeminiOnboarding';
import { useTierInfo, isFreeTier } from '../../hooks/useTierInfo';
import { GeminiOnboardingModal } from '../settings/GeminiOnboardingModal';
import { CampGlyph, useSpeakerCamp } from '../shared/CampGlyph';
import { SpeakerIdentity } from '../shared/SpeakerIdentity';
import { EmptyState } from '../shared/EmptyState';
import { ThinkingIndicator, MessageBubble } from '../shared/ChatBubble';
import { useFlag } from '../../hooks/useFeatureFlags';
import { UrlContextChip } from './UrlContextChip';
import { MarkdownOl, MarkdownP, MarkdownHeading } from './markdownBlocks';
import { HowPanel, type HowMethodsLink } from '../shared/HowPanel';
import { BdiGroundingView } from '../debate-workspace/TaxonomyRefs';
import { isAlreadyPublishedError } from '../debate-workspace/useShareToCommunity';
import { submitErrorText } from '../shared/LibrarySubmitToCommunity';
import './ChatWorkspace.css';
import { Copy } from 'lucide-react';

// ── Helpers ──────────────────────────────────────────────

function speakerLabel(speaker: string, seats: readonly Seat[]): string {
  if (speaker === 'user') return 'You';
  if (speaker === 'system') return 'System';
  return seats.find(s => s.key === speaker)?.label || speaker;
}

// t/4824: links to the Chat tool's methods docs (t/4825 — placeholder content, PR #4461, merged).
export const CHAT_HOW_METHODS_LINKS: HowMethodsLink[] = [
  { label: 'Theory of Success', docPath: 'docs/ux/chat-tool-theory-of-success.md' },
  { label: 'Theory of Operations', docPath: 'docs/ux/chat-tool-theory-of-operations.md' },
];

// ── Taxonomy ref pills ───────────────────────────────────

/**
 * `span` md-component factory: renders a `scanRefs`-detected ID token (marked
 * `ref-link` by remarkLinkifyRefs) as a selectable button that opens the shared
 * DetailPane; every other span (e.g. pov-name colorization) passes through
 * unchanged. Mirrors the debate RefLinkSpan (t/1776) but drives the surface's
 * local `selectedRef` via `onSelectRef` instead of a store (t/1777).
 */
function makeRefLinkSpan(onSelectRef: (ref: EntityRef) => void) {
  return function RefLinkSpan({ node: _node, className, children, ...props }: HTMLAttributes<HTMLSpanElement> & { node?: unknown }) {
    const topic = useTopic();
    if ((className ?? '').split(/\s+/).includes(REF_LINK_CLASS) && typeof children === 'string') {
      const ref = parseEntityRefIn(topic, children);
      if (ref) {
        return (
          <button
            type="button"
            className={REF_LINK_CLASS}
            title={`Show details for ${children}`}
            onClick={(e) => { e.stopPropagation(); onSelectRef(ref); }}
          >
            {children}
          </button>
        );
      }
    }
    return <span className={className} {...props}>{children}</span>;
  };
}


/**
 * Why grounding for an answer (t/167): the shared BdiGroundingView from debate, grouped by BDI.
 * Only answers get Chat's empty line (t/4862); a user message with no refs renders nothing.
 * t/1371 (Design, p/409#34): the groups start closed where the Why content is shown directly (Chat's own replies);
 * where it already sits behind another disclosure (the community view's Why toggle) the caller passes
 * `collapsibleGroups={false}`, so the rows show at once with plain group headings (the t/1308 layout), not two
 * stacked closed levels.
 */
export function TaxonomyRefsSection({ refs, emptyText, collapsibleGroups = true }: {
  refs: TaxonomyRef[] | undefined;
  emptyText?: string;
  collapsibleGroups?: boolean;
}) {
  const list = refs ?? [];
  if (list.length === 0 && !emptyText) return null;
  return <div className="chat-why"><BdiGroundingView refs={list} emptyText={emptyText} collapsibleGroups={collapsibleGroups} /></div>;
}

// ── Chat message ─────────────────────────────────────────

/** t/4724: redesigned agent turns lead with SpeakerIdentity's own avatar+camp-name (one unit);
 *  the pre-redesign glyph-only avatar is unchanged when the flag is off. User turns never show
 *  an avatar here — "You" renders in the header instead, beside the dark bubble (CSS). Split out
 *  of ChatMessage to keep its branching within the complexity budget. */
function ChatMessageAvatar({ isUser, chatRedesign, speaker, camp }: {
  isUser: boolean; chatRedesign: boolean; speaker: string; camp: string | undefined;
}) {
  if (isUser) return null;
  if (chatRedesign) return <SpeakerIdentity variant="avatar" speaker={speaker} className="chat-message-avatar-identity" />;
  if (!camp) return null;
  return (
    <div className="chat-message-avatar" data-camp={camp}>
      <CampGlyph camp={camp} size={14} />
    </div>
  );
}

/** The separate text label would duplicate SpeakerIdentity's own label once the redesign flag's
 *  avatar is showing, so this renders nothing for a redesigned agent turn. */
function ChatMessageHeader({ isUser, chatRedesign, speaker, camp }: {
  isUser: boolean; chatRedesign: boolean; speaker: string; camp: string | undefined;
}) {
  // t/3129: the open topic's seats, not the deprecated AI-three table.
  const seats = useTopicSeats();
  if (isUser) return <div className="chat-message-header"><span className="chat-message-speaker">You</span></div>;
  if (chatRedesign) return null;
  return (
    <div className="chat-message-header">
      <span className={`chat-message-speaker${camp ? ` camp-speaker-${camp}` : ''}`}>{speakerLabel(speaker, seats)}</span>
    </div>
  );
}

/** The markdown components of a chat answer: ref-link spans, ordered lists, paragraphs and headings. Shared by the final reply and the one still streaming (t/2517), so nothing re-renders differently at the end. */
function useChatMarkdownComponents(onSelectRef: (ref: EntityRef | null) => void) {
  return useMemo(() => ({
    span: makeRefLinkSpan(onSelectRef), ol: MarkdownOl, p: MarkdownP,
    h1: MarkdownHeading, h2: MarkdownHeading, h3: MarkdownHeading, h4: MarkdownHeading, h5: MarkdownHeading, h6: MarkdownHeading,
  }), [onSelectRef]);
}

/** The canonical remark plugin set of a chat answer: GFM, the topic's camp names in their colours (t/2757 S2c), ref-linkify (topic-aware: t/3353). */
function useChatAnswerRemarkPlugins(): Pluggable[] {
  const colorize = useColorizePovPlugin();
  const topic = useTopic();
  return useMemo<Pluggable[]>(() => [remarkGfm, colorize, [remarkLinkifyRefs, { topic }]], [colorize, topic]);
}

/** t/2517 (Design, t/2484): the reply in flight renders in the same frame as the final one (avatar, Why eyebrow, bubble, same markdown), so only the extras (grounding, How) appear at the end.
 *  `aria-busy` while it streams, and not a live region: assistive tech reads the finished reply once. */
function StreamingChatMessage({ speaker, content, onSelectRef }: { speaker: string; content: string; onSelectRef: (ref: EntityRef | null) => void }) {
  const remarkPlugins = useChatAnswerRemarkPlugins();
  const speakerCamp = useSpeakerCamp();
  const camp = speakerCamp(speaker);
  const mdComponents = useChatMarkdownComponents(onSelectRef);
  const chatRedesign = useFlag('DEBATE_CHAT_REDESIGN');
  return (
    <div className={`chat-message chat-speaker-${speaker}`} aria-busy="true" data-streaming="true">
      <ChatMessageAvatar isUser={false} chatRedesign={chatRedesign} speaker={speaker} camp={camp} />
      <div className="chat-message-body">
        <ChatMessageHeader isUser={false} chatRedesign={chatRedesign} speaker={speaker} camp={camp} />
        <span className="chat-message-why-eyebrow">Why</span>
        <MessageBubble role="assistant" className="chat-message-content markdown-body prose">
          <Markdown remarkPlugins={remarkPlugins} components={mdComponents}>{content}</Markdown>
        </MessageBubble>
      </div>
    </div>
  );
}

function ChatMessage({ entry, onSelectRef }: { entry: ChatEntry; onSelectRef: (ref: EntityRef | null) => void }) {
  const remarkPlugins = useChatAnswerRemarkPlugins();
  const isUser = entry.speaker === 'user';
  const speakerCamp = useSpeakerCamp();
  const camp = speakerCamp(entry.speaker);
  const mdComponents = useChatMarkdownComponents(onSelectRef);
  const chatRedesign = useFlag('DEBATE_CHAT_REDESIGN');

  return (
    <div className={`chat-message chat-speaker-${entry.speaker}${isUser ? ' chat-message-user' : ''}`}>
      <ChatMessageAvatar isUser={isUser} chatRedesign={chatRedesign} speaker={entry.speaker} camp={camp} />
      <div className="chat-message-body">
        <ChatMessageHeader isUser={isUser} chatRedesign={chatRedesign} speaker={entry.speaker} camp={camp} />
        {/* t/4824: "Why" labels the POV's answer content, matching The Question's own eyebrow. */}
        {!isUser && <span className="chat-message-why-eyebrow">Why</span>}
        <MessageBubble role={isUser ? 'user' : 'assistant'} className="chat-message-content markdown-body prose">
          <Markdown remarkPlugins={remarkPlugins} components={mdComponents}>{entry.content}</Markdown>
        </MessageBubble>
        <TaxonomyRefsSection refs={entry.taxonomy_refs} emptyText={isUser ? undefined : 'No taxonomy grounding recorded for this answer.'} />
        {!isUser && entry.url_context_metadata && (
          <UrlContextChip metadata={entry.url_context_metadata} />
        )}
        {!isUser && <HowPanel rawPrompt={entry.raw_prompt} rawResponse={entry.raw_response} methodsLinks={CHAT_HOW_METHODS_LINKS} />}
      </div>
    </div>
  );
}

// ── Progress indicator ───────────────────────────────────

function useElapsedTimer(active: boolean): string {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (!active) { setSecs(0); return; }
    setSecs(0);
    const id = setInterval(() => setSecs(s => s + 1), 1000);
    return () => clearInterval(id);
  }, [active]);
  const m = Math.floor(secs / 60);
  const s = (secs % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function ProgressIndicator() {
  const chatActivity = useChatStore(s => s.chatActivity);
  const elapsed = useElapsedTimer(chatActivity != null);

  if (!chatActivity) return null;

  return (
    <ThinkingIndicator className="chat-generating">
      <span className="chat-generating-dots">
        <span>{chatActivity}</span>
        <span className="chat-generating-elapsed">{elapsed}</span>
        <span className="dot-animation" />
      </span>
    </ThinkingIndicator>
  );
}

// ── Mode selector (in header) ────────────────────────────

function ModeSelector({ mode, onChange }: { mode: ChatMode; onChange: (m: ChatMode) => void }) {
  const modes: ChatMode[] = ['brainstorm', 'inform', 'decide'];

  return (
    <div className="chat-mode-selector">
      {modes.map((m) => (
        <button
          key={m}
          className={`chat-mode-pill${mode === m ? ' active' : ''}`}
          data-mode={m}
          onClick={() => onChange(m)}
          title={CHAT_MODE_INFO[m].description}
        >
          {CHAT_MODE_INFO[m].label}
        </button>
      ))}
    </div>
  );
}

// ── Export button ────────────────────────────────────────

type ChatExportFormat = 'markdown' | 'text' | 'pdf';
const EXPORT_FORMATS: { id: ChatExportFormat; label: string }[] = [
  { id: 'pdf', label: 'PDF' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'text', label: 'Text' },
];

function ExportButton({ chat }: { chat: { topic: string; mode: ChatMode; pover: string; transcript: ChatEntry[] } }) {
  const [showMenu, setShowMenu] = useState(false);
  const [exportState, setExportState] = useState<'idle' | 'exporting'>('idle');
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const isEmpty = chat.transcript.length === 0;
  const pdfHelpId = useId();
  const showPdfHelp = !isElectronMode(); // desktop prints its own footer

  useEffect(() => {
    if (!showMenu) return;
    const handleClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setShowMenu(false);
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [showMenu]);

  useEffect(() => {
    if (showMenu && menuRef.current) {
      const first = menuRef.current.querySelector<HTMLButtonElement>('[role="menuitem"]');
      first?.focus();
    }
  }, [showMenu]);

  const handleExport = useCallback(async (format: ChatExportFormat) => {
    setShowMenu(false);
    setExportState('exporting');
    try {
      await api.exportChatToFile(
        chat.transcript,
        format,
        { title: chat.topic, mode: chat.mode as 'brainstorm' | 'inform' | 'decide', pov: chat.pover as Exclude<SpeakerId, 'user'>,
          // t/2502: the desktop PDF turns taxonomy references into links under this base (main WARNs once when it is absent).
          baseUrl: useTaxonomyStore.getState().communityServerUrl || undefined },
      );
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'chat-export',
        level: 'error',
        message: `Failed to export chat as ${format}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    } finally {
      setExportState('idle');
      buttonRef.current?.focus();
    }
  }, [chat]);

  const handleMenuKeyDown = useCallback((e: React.KeyboardEvent) => {
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    if (!items?.length) return;
    const currentIdx = Array.from(items).indexOf(document.activeElement as HTMLButtonElement);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(currentIdx + 1) % items.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length].focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setShowMenu(false);
      buttonRef.current?.focus();
    }
  }, []);

  return (
    <div ref={containerRef} className="chat-export-container">
      <button
        ref={buttonRef}
        className="btn btn-sm chat-export-btn"
        onClick={() => setShowMenu(!showMenu)}
        disabled={isEmpty || exportState === 'exporting'}
        title={isEmpty ? 'Nothing to export yet' : 'Export chat'}
        aria-label="Export chat"
        aria-haspopup="menu"
        aria-expanded={showMenu}
      >
        {exportState === 'exporting' ? (
          <span className="chat-export-spinner" />
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        )}
      </button>
      {showMenu && (
        <div ref={menuRef} className="chat-export-menu" role="menu" onKeyDown={handleMenuKeyDown}>
          {EXPORT_FORMATS.map(f => (
            <Fragment key={f.id}>
              <button
                className="chat-export-menu-item"
                role="menuitem"
                tabIndex={-1}
                aria-describedby={f.id === 'pdf' && showPdfHelp ? pdfHelpId : undefined}
                onClick={() => void handleExport(f.id)}
              >
                {f.label}
              </button>
              {/* t/2487 (Design): the web PDF is the browser's print dialog, which adds its own page title and address unless
                  Headers and footers is off. Static text, not a menuitem, so arrow keys skip it; the PDF item describes itself with it. */}
              {f.id === 'pdf' && showPdfHelp && (
                <p id={pdfHelpId} className="chat-export-menu-help">
                  To remove the page title and address from the printout, turn off Headers and footers in the print dialog.
                </p>
              )}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Main workspace ───────────────────────────────────────

type ActiveChat = NonNullable<ReturnType<typeof useChatStore.getState>['activeChat']>;
type ShareState = 'idle' | 'sharing' | 'success' | 'error';
type ResizePanel = ReturnType<typeof useResizableRightPanel>;

const SESSION_PANEL_ID = 'chat-session-panel';

function ChatHeader({ activeChat, shareState, onShare, detailsOpen, onToggleDetails }: {
  activeChat: ActiveChat;
  shareState: ShareState;
  onShare: () => void;
  detailsOpen: boolean;
  onToggleDetails: () => void;
}) {
  return (
    <div className="chat-header">
      {/* t/4690: the in-page back chevron is removed — the location bar (t/4640/t/4689) is now
         the one way up to the collection, per Design (t/4690#11). */}
      <div className="chat-header-titles">
        <span className="chat-header-eyebrow">Individual Chat</span>
        <h1 className="chat-header-title">{activeChat.title}</h1>
      </div>
      <div className="chat-header-right">
        <SpeakerIdentity variant="avatar" speaker={activeChat.pover} className="chat-header-camp-chip" />
        <span className="chat-header-mode-pill" title={CHAT_MODE_INFO[activeChat.mode].description}>
          {CHAT_MODE_INFO[activeChat.mode].label.toUpperCase()}
        </span>
        {/* t/2490 (Design p/53#106): the three actions wrap as one unit on a phone, so Share is never orphaned on its own line. */}
        <div className="chat-header-actions">
          <ExportButton chat={activeChat} />
          {/* t/2490: below 768px the Session panel (Session ID and Copy) is closed; this opens it. Hidden at desktop width, where the panel is a fixed column. */}
          <button
            type="button"
            className="btn btn-sm chat-details-btn"
            aria-expanded={detailsOpen}
            aria-controls={SESSION_PANEL_ID}
            onClick={onToggleDetails}
          >
            Details
          </button>
          <button
            className="btn btn-sm chat-share-btn"
            onClick={onShare}
            disabled={shareState !== 'idle'}
            title="Submit this chat for community review"
          >
            {shareState === 'sharing' ? 'Sharing...' : 'Share'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** t/4724: "The Question" card — the opening topic in large serif. No tag row (TL ruling,
 *  p/513#36): the mockup's one-word topic chips have no backing data, and inventing them from
 *  taxonomy_refs would show long node labels instead, nothing like the mockup. */
function QuestionCard({ topic }: { topic: string }) {
  return (
    <div className="chat-question-card">
      <span className="chat-question-eyebrow">The Question</span>
      <p className="chat-question-text">{topic}</p>
    </div>
  );
}

function ChatSessionPanel({ activeChat, open }: { activeChat: ActiveChat; open: boolean }) {
  // t/3129: the open topic's seats, not the deprecated AI-three table — "Unknown POVer" only when
  // the topic has no seat for the speaker, never because the speaker is a non-AI camp.
  const seats = useTopicSeats();
  const seatKnown = seats.some(s => s.key === activeChat.pover);
  const [copied, setCopied] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  // t/2490: on a narrow screen the open panel sits first in the reading row, whose transcript is scrolled to its end, so scroll that row (only) back to the top.
  useEffect(() => { if (open) panelRef.current?.parentElement?.scrollTo?.({ top: 0 }); }, [open]);

  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(activeChat.id).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }, [activeChat.id]);

  return (
    <div ref={panelRef} id={SESSION_PANEL_ID} className={`chat-session-panel${open ? ' chat-session-panel-open' : ''}`}>
      <h2 className="chat-session-panel-title">Session</h2>

      <div className="chat-session-panel-section">
        <span className="chat-session-panel-label">Talking to</span>
        <SpeakerIdentity variant="avatar" speaker={activeChat.pover} />
        <button
          type="button"
          className="chat-session-bdi-link"
          onClick={() => useTaxonomyStore.getState().setActiveTab(activeChat.pover)}
        >
          Beliefs, desires &amp; intentions
        </button>
      </div>

      <div className="chat-session-panel-section">
        <span className="chat-session-panel-label">
          Mode
          <span className="chat-session-info-dot" title={CHAT_MODE_INFO[activeChat.mode].description} aria-label={CHAT_MODE_INFO[activeChat.mode].description}>ⓘ</span>
        </span>
        <span className="chat-session-mode-value">{CHAT_MODE_INFO[activeChat.mode].label}</span>
      </div>

      <div className="chat-session-panel-section">
        <span className="chat-session-panel-label">Session ID</span>
        <div className="chat-session-id-row">
          <span className="chat-session-id-value">{activeChat.id}</span>
          <button type="button" className="chat-session-copy-btn" onClick={handleCopy} aria-label="Copy session ID" title="Copy session ID">
            {copied ? '✓' : <Copy size={14} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {!seatKnown && <span className="lib-empty-value">Unknown POVer</span>}
    </div>
  );
}

function ShareResult({ shareState, shareError, onDismiss }: {
  shareState: ShareState;
  shareError: string | null;
  onDismiss: () => void;
}) {
  return (
    <>
      {shareState === 'success' && (
        <CommunityShareBanner
          itemType="chat"
          compact
          onDismiss={onDismiss}
        />
      )}
      {shareState === 'error' && shareError && (
        <div className="chat-share-error">
          {shareError}
          <button
            onClick={onDismiss}
            style={{ marginLeft: 4, background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: 0, fontSize: 'inherit' }}
            aria-label="Dismiss error"
          >✕</button>
        </div>
      )}
    </>
  );
}

function ChatTranscript({ activeChat, chatGenerating, chatActivity, onSelectRef, transcriptEndRef }: {
  activeChat: ActiveChat;
  chatGenerating: boolean;
  chatActivity: string | null;
  onSelectRef: (ref: EntityRef | null) => void;
  transcriptEndRef: React.RefObject<HTMLDivElement | null>;
}) {
  const chatStreamingText = useChatStore(s => s.chatStreamingText);
  const heroElapsed = useElapsedTimer(activeChat.transcript.length === 0 && chatGenerating && chatStreamingText == null);
  return (
    <div className="chat-transcript">
      {activeChat.transcript.length === 0 && chatGenerating && chatStreamingText == null ? (
        <div className="chat-generating-hero">
          <div className="chat-generating-spinner" />
          <span>{chatActivity || 'Preparing conversation...'}</span>
          <span className="chat-generating-elapsed">{heroElapsed}</span>
        </div>
      ) : (
        <>
          {activeChat.transcript.map((entry) => (
            isModeChangeMarker(entry)
              ? <ModeChangeMarker key={entry.id} entry={entry} />
              : <ChatMessage key={entry.id} entry={entry} onSelectRef={onSelectRef} />
          ))}
          {chatStreamingText != null ? (
            <StreamingChatMessage speaker={activeChat.pover} content={chatStreamingText} onSelectRef={onSelectRef} />
          ) : (
            <ProgressIndicator />
          )}
        </>
      )}
      <div ref={transcriptEndRef} />
    </div>
  );
}

function ChatInputBar({ input, onInputChange, onKeyDown, onSend, chatGenerating, mode, onModeChange, poverLabel }: {
  input: string;
  onInputChange: (v: string) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  onSend: () => void;
  chatGenerating: boolean;
  mode: ChatMode;
  onModeChange: (m: ChatMode) => void;
  poverLabel: string;
}) {
  return (
    <div className="chat-input-bar">
      <textarea
        className="chat-input"
        placeholder={`Ask the ${poverLabel} a follow-up…`}
        value={input}
        onChange={(e) => onInputChange(e.target.value)}
        onKeyDown={onKeyDown}
        disabled={chatGenerating}
        rows={1}
      />
      <div className="chat-input-bar-controls">
        <ModeSelector mode={mode} onChange={onModeChange} />
        <button
          className="chat-send-btn"
          onClick={onSend}
          disabled={!input.trim() || chatGenerating}
          aria-label="Send"
          title="Send"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" /></svg>
        </button>
      </div>
    </div>
  );
}

function ChatDetailPane({ selectedRef, onSelectRef, detailWidth, onDetailResize, onDetailTouchStart }: {
  selectedRef: EntityRef | null;
  onSelectRef: (ref: EntityRef | null) => void;
  detailWidth: number;
  onDetailResize: ResizePanel['onMouseDown'];
  onDetailTouchStart: ResizePanel['onTouchStart'];
}) {
  if (!selectedRef) return null;
  return (
    <>
    <div className="resize-handle" onMouseDown={onDetailResize} onTouchStart={onDetailTouchStart} />
    <div
      className="chat-refpane-host"
      // eslint-disable-next-line local/no-inline-style -- dynamic resizable panel width
      style={{ width: detailWidth }}
    >
      <DetailPane
        className="chat-refpane"
        selectedRef={selectedRef}
        onSelectRef={onSelectRef}
        onClose={() => onSelectRef(null)}
      />
    </div>
    </>
  );
}

export function ChatWorkspace() {
  const {
    activeChat, chatLoading, chatError, chatGenerating, chatActivity,
    sendMessage, generateOpening, changeMode,
  } = useChatStore();
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const hasTriggeredOpening = useRef(false);
  const [input, setInput] = useState('');
  const [shareState, setShareState] = useState<'idle' | 'sharing' | 'success' | 'error'>('idle');
  const [shareError, setShareError] = useState<string | null>(null);
  const [selectedRef, setSelectedRef] = useState<EntityRef | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false); // t/2490: the Session panel on a narrow screen
  const profile = useUserProfile();
  const { width: detailWidth, onMouseDown: onDetailResize, onTouchStart: onDetailTouchStart } = useResizableRightPanel({
    storageKey: 'taxonomy-editor-chat-detail-width',
    defaultWidth: 380,
    minWidth: 280,
    maxWidth: 600,
  });
  const { modalProps: geminiModalProps, checkAndShow: checkGeminiOnboarding } = useGeminiOnboarding();
  const { tier: tierInfo } = useTierInfo();
  const freeTier = isFreeTier(tierInfo);
  // t/3129: the open topic's seats, not the deprecated AI-three table.
  const seats = useTopicSeats();

  const handleShare = useCallback(async () => {
    if (!activeChat) return;
    try {
      setShareState('sharing');
      setShareError(null);
      await api.submitToCommunity('chat', activeChat);
      setShareState('success');
    } catch (err: unknown) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'chat-workspace',
        level: 'error',
        message: 'Failed to share chat to community',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      // t/3678: a repeat share is the server's duplicate refusal, not a failure worth printing raw —
      // show the line the desktop already uses (submitErrorText maps /already/i to it).
      const msg = isAlreadyPublishedError(err)
        ? submitErrorText(err)
        : 'Failed: ' + (err instanceof Error ? err.message : String(err));
      setShareError(msg);
      setShareState('error');
    }
  }, [activeChat]);

  // Clear selection when chat changes
  useEffect(() => {
    setSelectedRef(null);
  }, [activeChat?.id]);

  // Sync address bar with active chat ID (web popout only)
  useEffect(() => {
    if (!activeChat?.id) return;
    if (!window.location.hash.startsWith('#chat-window')) return;
    const next = `#chat-window?id=${encodeURIComponent(activeChat.id)}`;
    if (window.location.hash !== next) {
      window.history.replaceState(null, '', next);
    }
  }, [activeChat?.id]);

  // Auto-scroll to bottom on new messages
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeChat?.transcript.length, chatGenerating]);

  // Reset opening trigger when chat changes — must precede the trigger effect
  // so the ref is cleared before the trigger check runs in the same render.
  useEffect(() => {
    hasTriggeredOpening.current = false;
    setDetailsOpen(false); // t/2490 (Design): the Details panel starts closed for each chat
  }, [activeChat?.id]);

  // Auto-trigger opening message
  useEffect(() => {
    if (activeChat && activeChat.transcript.length === 0 && !hasTriggeredOpening.current && !chatGenerating) {
      hasTriggeredOpening.current = true;
      void generateOpening();
    }
  }, [activeChat, chatGenerating, generateOpening]);

  const handleSend = useCallback(async () => {
    if (!input.trim() || chatGenerating) return;
    await checkGeminiOnboarding({ freeTier });
    const msg = input;
    setInput('');
    getGlobalRecorder()?.record({ type: 'user.action', component: 'chat', level: 'info', message: 'chat.send', data: { chat_id: activeChat?.id, mode: activeChat?.mode, pover: activeChat?.pover, message_length: msg.length } });
    await sendMessage(msg);
  }, [input, chatGenerating, sendMessage, checkGeminiOnboarding, freeTier]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  }, [handleSend]);

  if (chatLoading) {
    return <div className="chat-workspace"><div className="chat-loading" role="status">Loading...</div></div>;
  }

  if (!activeChat) {
    return (
      <div className="chat-workspace">
        <EmptyState
          headline="No chat selected"
          direction="Select a chat or start a new one."
        />
      </div>
    );
  }

  const activePoverLabel = seats.find(s => s.key === activeChat.pover)?.label ?? activeChat.pover;

  return (
    <div className={`chat-workspace${selectedRef ? ' has-detail-pane' : ''}`}>
      <div className="chat-main-column">
        {/* Header */}
        <ChatHeader activeChat={activeChat} shareState={shareState} onShare={handleShare} detailsOpen={detailsOpen} onToggleDetails={() => setDetailsOpen(v => !v)} />

        <div className="chat-reading-row">
          <div className="chat-reading-column">
            {/* Share result banner */}
            <ShareResult shareState={shareState} shareError={shareError} onDismiss={() => setShareState('idle')} />

            {/* Error bar */}
            {chatError && (
              <div className="chat-error">{chatError}</div>
            )}

            {/* t/4824: The Question now scrolls with the transcript instead of sitting pinned
                above it — one shared scroll region for both. */}
            <div className="chat-scroll-region">
              <QuestionCard topic={activeChat.topic} />

              <ChatTranscript
                activeChat={activeChat}
                chatGenerating={chatGenerating}
                chatActivity={chatActivity}
                onSelectRef={setSelectedRef}
                transcriptEndRef={transcriptEndRef}
              />
            </div>

            {/* Input bar */}
            <ChatInputBar
              input={input}
              onInputChange={setInput}
              onKeyDown={handleKeyDown}
              onSend={handleSend}
              chatGenerating={chatGenerating}
              mode={activeChat.mode}
              poverLabel={activePoverLabel}
              onModeChange={(m) => { getGlobalRecorder()?.record({ type: 'user.action', component: 'chat', level: 'info', message: 'chat.mode_switch', data: { chat_id: activeChat.id, from: activeChat.mode, to: m } }); void changeMode(m); }}
            />
          </div>

          {/* t/4724: the Session panel is a second, always-present right column, independent of
             the ref-link detail pane below (which only appears when a prose ref is clicked —
             a deliberate deviation from the design posted on t/4724#1, which proposed folding
             ref-detail into the reading column; keeping ChatDetailPane's existing mechanism
             unchanged was the much lower-risk option and loses nothing). */}
          <ChatSessionPanel activeChat={activeChat} open={detailsOpen} />
        </div>
      </div>

      <ChatDetailPane
        selectedRef={selectedRef}
        onSelectRef={setSelectedRef}
        detailWidth={detailWidth}
        onDetailResize={onDetailResize}
        onDetailTouchStart={onDetailTouchStart}
      />
      <GeminiOnboardingModal {...geminiModalProps} />
    </div>
  );
}
