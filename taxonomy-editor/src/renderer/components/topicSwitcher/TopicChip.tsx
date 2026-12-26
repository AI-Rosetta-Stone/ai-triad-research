// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3371 (docs/ux/new-topic-flow.md 2.1): the chip that says which topic is open, on every tool. Desktop only.

import { useEffect, useRef, useState } from 'react';
import { api } from '@bridge';
import { readSetupFlow } from '../topicSetup/TopicSetupView';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { errorParts, TopicList } from './TopicList';
import './TopicSwitcher.css';

interface Open { name: string | null; path: string | null; settingUp: boolean }

/** The list names the open folder, which the page's topic context does not while a topic is in setup. */
async function readOpen(): Promise<Open> {
  try {
    const [list, read] = await Promise.all([api.topicList!(), readSetupFlow()]);
    const row = list.topics.find(t => t.open);
    return { name: row?.name ?? null, path: row?.path ?? null, settingUp: read.flow !== null && read.flow.stages['3']?.state !== 'approved' };
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-switcher', level: 'error', message: 'The open topic could not be read.', error: errorParts(err) });
    return { name: null, path: null, settingUp: false };
  }
}

export function TopicChip({ fallbackName }: { fallbackName: string }) {
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState<Open>({ name: null, path: null, settingUp: false });
  const host = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const name = topic.name ?? fallbackName;

  useEffect(() => {
    let live = true;
    void readOpen().then(read => { if (live) setTopic(read); });
    return () => { live = false; };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!host.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  const close = () => { setOpen(false); button.current?.focus({ preventScroll: true }); };
  return (
    <span ref={host} className="topic-chip-host" onKeyDown={e => { if (open && e.key === 'Escape') { e.stopPropagation(); close(); } }}>
      <button
        ref={button}
        type="button"
        className="nav-locbar-btn topic-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Topic: ${name}. Switch topic`}
        title={topic.path ? `${name}\n${topic.path}` : name}
        onClick={() => setOpen(o => !o)}
      >
        <span aria-hidden="true">▣</span>
        <span className="topic-chip-name">{name}</span>
        {topic.settingUp && <span className="topic-row-tag">Setting up</span>}
        <span aria-hidden="true">▾</span>
      </button>
      {open && <div className="topic-popover"><TopicList onDone={close} /></div>}
    </span>
  );
}
