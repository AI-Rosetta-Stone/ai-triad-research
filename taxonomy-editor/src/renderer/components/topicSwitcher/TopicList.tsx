// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3371 (docs/ux/new-topic-flow.md 7): the topics opened on this computer. Shown under the location bar's chip, and on the page a
// topic that cannot be loaded shows, so it needs no topic context. The main process asks before a restart that would lose work (t/3365).

import { useCallback, useEffect, useState, type KeyboardEvent } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TopicListAnswer } from '../../bridge/topicSwitchTypes';
import './TopicSwitcher.css';

/** The error half of a record; the record() call itself stays in each catch (ADR-003). */
export function errorParts(err: unknown): { name: string; message: string; stack?: string } {
  const e = err as Error;
  return { name: e.name ?? 'Error', message: e.message ?? String(err), stack: e.stack };
}

type Topic = TopicListAnswer['topics'][number];
type Status = { kind: 'idle' } | { kind: 'problem'; text: string } | { kind: 'opening'; name: string };

const UNREADABLE = 'The list of topics could not be read.';
const NOT_OPENED = 'That topic could not be opened.';
const NOT_REMOVED = 'That topic could not be taken off the list.';

function moveFocus(event: KeyboardEvent<HTMLDivElement>): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[(at + step + items.length) % items.length]?.focus({ preventScroll: true });
}

function TopicRow({ topic, disabled, onChoose, onForget }: { topic: Topic; disabled: boolean; onChoose: () => void; onForget: () => void }) {
  const off = disabled || topic.missing;
  return (
    <div className="topic-row" role="none">
      <button type="button" role="menuitemradio" aria-checked={topic.open} aria-disabled={off && !topic.open} className="topic-row-choose" onClick={off && !topic.open ? undefined : onChoose}>
        <span className="topic-row-check" aria-hidden="true">{topic.open ? '✓' : ''}</span>
        <span className="topic-row-text">
          <strong>{topic.name}</strong>
          {topic.missing && <span className="topic-row-tag">Folder not found</span>}
          <span className="topic-row-path">{topic.path}</span>
        </span>
      </button>
      {!topic.open && (
        <button type="button" role="menuitem" className="topic-row-remove" aria-label={`Remove ${topic.name} from the list`} title="Takes it off this list. The folder is left alone." onClick={onForget}>Remove</button>
      )}
    </div>
  );
}

export function TopicList({ onDone }: { /** The open topic was chosen: there is nothing to do. */ onDone?: () => void }) {
  const [list, setList] = useState<TopicListAnswer | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  const fail = useCallback((text: string) => setStatus({ kind: 'problem', text }), []);
  const load = useCallback(async () => {
    try {
      setList(await api.topicList!());
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-switcher', level: 'error', message: UNREADABLE, error: errorParts(err) });
      fail(UNREADABLE);
    }
  }, [fail]);
  useEffect(() => { void load(); }, [load]);

  const switchTo = async (path: string, name: string) => {
    setStatus({ kind: 'opening', name });
    try {
      const answer = await api.topicSwitch!(path);
      if (!answer.ok) setStatus(answer.cancelled ? { kind: 'idle' } : { kind: 'problem', text: answer.reason });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-switcher', level: 'error', message: NOT_OPENED, error: errorParts(err) });
      fail(NOT_OPENED);
    }
  };
  const openFolder = async () => {
    setStatus({ kind: 'idle' });
    try {
      const pick = await api.topicPickFolder!();
      if (pick.cancelled) return;
      if (!pick.ok) setStatus({ kind: 'problem', text: pick.reason });
      else await switchTo(pick.path, pick.name);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-switcher', level: 'error', message: NOT_OPENED, error: errorParts(err) });
      fail(NOT_OPENED);
    }
  };
  const forget = async (path: string) => {
    try {
      await api.topicForget!(path);
      await load();
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-switcher', level: 'error', message: NOT_REMOVED, error: errorParts(err) });
      fail(NOT_REMOVED);
    }
  };

  const disabled = list?.disabled != null;
  return (
    <div className="topic-list">
      {list?.disabled && <p className="topic-list-note">{list.disabled}</p>}
      <div role="menu" aria-label="Topics on this computer" onKeyDown={moveFocus}>
        <p className="topic-list-title" aria-hidden="true">Topics on this computer</p>
        {list?.topics.map(t => (
          <TopicRow key={t.path} topic={t} disabled={disabled} onChoose={() => { if (t.open) onDone?.(); else void switchTo(t.path, t.name); }} onForget={() => void forget(t.path)} />
        ))}
        <button type="button" role="menuitem" className="topic-list-open" aria-disabled={disabled} onClick={disabled ? undefined : () => void openFolder()}>Open a topic folder…</button>
      </div>
      {status.kind === 'problem' && <p className="topic-list-problem" role="alert">{status.text}</p>}
      {status.kind === 'opening' && <p className="topic-list-note" role="status">Opening {status.name}…</p>}
      <p className="topic-list-note">Switching restarts the app onto the other topic. You are asked first if work would be lost.</p>
    </div>
  );
}
