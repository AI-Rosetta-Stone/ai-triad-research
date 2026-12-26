// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3371 (docs/ux/new-topic-flow.md 7): the topics opened on this computer. Shown under the location bar's chip, and on the page a
// topic that cannot be loaded shows, so it needs no topic context. The main process asks before a restart that would lose work (t/3365).

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TopicListAnswer } from '../../bridge/topicSwitchTypes';
import { SETUP_STEPS } from '../topicSetup/setupSteps';
import { NewTopicDialog } from './NewTopicDialog';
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
const NOT_SHOWN = 'That folder could not be shown.';
const NOT_REMOVED = 'That topic could not be taken off the list.';

function moveFocus(event: KeyboardEvent<HTMLDivElement>): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[(at + step + items.length) % items.length]?.focus({ preventScroll: true });
}

const STATE_TAG = { builtin: 'Built in', ready: 'Ready' } as const;

function tagOf(topic: Topic): string | null {
  if (topic.missing) return 'Folder not found';
  if (topic.state === 'setup') return topic.step === null ? 'Setting up' : `Setting up: step ${topic.step} of ${SETUP_STEPS.length}`;
  return topic.state === null ? null : STATE_TAG[topic.state];
}

interface RowProps { topic: Topic; disabled: boolean; onChoose: () => void; onForget: () => void; onShowFolder: () => void }

/** The row's own actions, behind its ⋯ button. The open topic stays on the list, so it offers no removal. */
function RowActions({ topic, onForget, onShowFolder }: Pick<RowProps, 'topic' | 'onForget' | 'onShowFolder'>) {
  return (
    <div className="topic-row-actions" role="none">
      {!topic.missing && <button type="button" role="menuitem" onClick={onShowFolder}>Show in folder</button>}
      {!topic.open && <button type="button" role="menuitem" title="The folder is left alone." onClick={onForget}>Remove from the list</button>}
    </div>
  );
}

function TopicRow({ topic, disabled, onChoose, onForget, onShowFolder }: RowProps) {
  const [more, setMore] = useState(false);
  // The open topic only closes the list, so it is never marked off.
  const off = !topic.open && (disabled || topic.missing);
  const tag = tagOf(topic);
  return (
    <div role="none">
      <div className="topic-row" role="none">
        <button type="button" role="menuitemradio" aria-checked={topic.open} aria-disabled={off} className="topic-row-choose" onClick={off ? undefined : onChoose}>
          <span className="topic-row-check" aria-hidden="true">{topic.open ? '✓' : ''}</span>
          <span className="topic-row-text">
            <span><strong>{topic.name}</strong>{tag && <span className="topic-row-tag"> {tag}</span>}</span>
            {topic.description && <span className="topic-row-description">{topic.description}</span>}
            {topic.documentsMissing && <span className="topic-row-documents">Its documents aren&apos;t on this computer.</span>}
            <span className="topic-row-path">{topic.path}</span>
          </span>
        </button>
        {!(topic.open && topic.missing) && (
          <button type="button" role="menuitem" className="topic-row-more" aria-expanded={more} aria-label={`More actions for ${topic.name}`} onClick={() => setMore(m => !m)}>⋯</button>
        )}
      </div>
      {more && <RowActions topic={topic} onForget={onForget} onShowFolder={onShowFolder} />}
    </div>
  );
}

interface ListProps {
  /** The open topic was chosen: there is nothing to do. */
  onDone?: () => void;
  /** The popover takes the keyboard (spec 7); the list on the error page does not. */
  takeFocus?: boolean;
}

export function TopicList({ onDone, takeFocus }: ListProps) {
  const menu = useRef<HTMLDivElement>(null);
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
  useEffect(() => {
    if (!takeFocus || !list) return;
    const open = menu.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    (open ?? menu.current?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus({ preventScroll: true });
  }, [takeFocus, list]);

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

  const showFolder = async (path: string) => {
    try {
      await api.topicShowFolder!(path);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-switcher', level: 'error', message: NOT_SHOWN, error: errorParts(err) });
      fail(NOT_SHOWN);
    }
  };

  const disabled = list?.disabled != null;
  const [adding, setAdding] = useState(false);
  // A second click while one switch is under way would ask the restart question twice (Tech Lead, p/10#2230).
  const busy = status.kind === 'opening';
  return (
    <>
    <div className="topic-list">
      {list?.disabled && <p className="topic-list-note">{list.disabled}</p>}
      <div ref={menu} role="menu" aria-label="Topics on this computer" onKeyDown={moveFocus}>
        <p className="topic-list-title" aria-hidden="true">Topics on this computer</p>
        {list?.topics.map(t => (
          <TopicRow key={t.path} topic={t} disabled={disabled} onChoose={() => { if (t.open) onDone?.(); else if (!busy) void switchTo(t.path, t.name); }} onForget={() => void forget(t.path)} onShowFolder={() => void showFolder(t.path)} />
        ))}
        <button type="button" role="menuitem" className="topic-list-open" aria-haspopup="dialog" aria-disabled={disabled} onClick={disabled || busy ? undefined : () => setAdding(true)}>New topic…</button>
        <button type="button" role="menuitem" className="topic-list-open" aria-disabled={disabled} onClick={disabled || busy ? undefined : () => void openFolder()}>Open a topic folder…</button>
      </div>
      {status.kind === 'problem' && <p className="topic-list-problem" role="alert">{status.text}</p>}
      {status.kind === 'opening' && <p className="topic-list-note" role="status">Opening {status.name}…</p>}
      <p className="topic-list-note">Switching restarts the app onto the other topic. You are asked first if work would be lost.</p>
    </div>
    {adding && <NewTopicDialog onClose={() => setAdding(false)} />}
    </>
  );
}
