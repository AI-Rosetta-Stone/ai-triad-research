// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3772: what a New debate is for, and the fields Test my draft asks for. The draft is the person's own text:
// pasted, read from a file, or a link. `decides` and `fixed` are private to the author (t/3770#2): they are saved
// as `author_private`, which every export and share copy drops, and they are never logged or sent to a model.

import { useMemo, useState, type RefObject } from 'react';
import { api } from '@bridge';
import type { DebateSession, DebateSourceType } from '../../types/debate';

export type DebateUse = NonNullable<DebateSession['use']>;

/** The same shape the dialog's own topic and source fields fill, so Start treats a draft like any source. */
export interface DraftSourceInput {
  activeAdder: 'source'; sourceType: DebateSourceType; sourceRef: string;
  fileName: string; sourceContent: string; topic: string;
}

export interface NewDebateDraft {
  use: DebateUse; setUse: (use: DebateUse) => void;
  drafting: boolean;
  text: string; setText: (v: string) => void;
  fileName: string; pickFile: () => Promise<void>;
  linking: boolean; setLinking: (v: boolean) => void;
  link: string; setLink: (v: string) => void;
  decides: string; setDecides: (v: string) => void;
  /** t/3809: whether the second company checks the list too. */
  useBoth: boolean; setUseBoth: (v: boolean) => void;
  fixed: string; setFixed: (v: string) => void;
  /** Null unless Test my draft is chosen: Start then reads the dialog's own topic and source. */
  input: DraftSourceInput | null;
  hasDraft: boolean;
  /** What `createDebate` saves. 'explore' is what a debate with no `use` means, so it adds nothing. */
  createOptions: { use?: DebateUse; authorPrivate?: { decides?: string; fixed?: string } };
}

const TITLE_CHARS = 60;

/** The first line of a pasted draft, for the debate's working topic. */
function firstLine(text: string): string {
  const line = text.trim().split('\n', 1)[0].trim();
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 3)}...` : line;
}

function privateAnswers(decides: string, fixed: string): { decides?: string; fixed?: string } | undefined {
  const answers = { ...(decides.trim() && { decides: decides.trim() }), ...(fixed.trim() && { fixed: fixed.trim() }) };
  return Object.keys(answers).length ? answers : undefined;
}

/** Where focus lands when a home button opened the dialog with a use: that use's main box, not the close button.
 *  Looked up when `useDialog` reads it, after the box has rendered. Unset otherwise, so the dialog keeps its usual focus. */
export function useUseFocus(initialUse: DebateUse | undefined): RefObject<HTMLElement | null> | undefined {
  return useMemo(() => (initialUse
    ? { get current() { return document.getElementById(initialUse === 'test_draft' ? 'ndd-draft' : 'ndd-topic'); } }
    : undefined), [initialUse]);
}

export function useNewDebateDraft(initialUse: DebateUse = 'explore'): NewDebateDraft {
  const [use, setUse] = useState<DebateUse>(initialUse);
  const [text, setText] = useState('');
  // Only the file's name is kept, never its path: the path holds the person's account name and would travel as the title and source.
  const [fileName, setFileName] = useState('');
  const [linking, setLinking] = useState(false);
  const [link, setLink] = useState('');
  const [decides, setDecides] = useState('');
  const [fixed, setFixed] = useState('');
  const [useBoth, setUseBoth] = useState(true);
  const drafting = use === 'test_draft';

  const pickFile = async () => {
    const result = await api.pickDocumentFile();
    if (result.cancelled || !result.filePath || !result.content) return;
    setFileName(result.filePath.split(/[\\/]/).pop() ?? '');
    setText(result.content);
  };

  const source: DraftSourceInput = linking
    ? { activeAdder: 'source', sourceType: 'url', sourceRef: link, fileName: '', sourceContent: '', topic: '' }
    : { activeAdder: 'source', sourceType: 'document', sourceRef: fileName, fileName: fileName || firstLine(text), sourceContent: text, topic: '' };
  const authorPrivate = drafting ? privateAnswers(decides, fixed) : undefined;

  return {
    use, setUse, drafting, text, fileName, pickFile,
    // A draft that was typed or pasted over is no longer that file.
    setText: (v: string) => { setText(v); setFileName(''); },
    linking, setLinking, link, setLink, decides, setDecides, fixed, setFixed, useBoth, setUseBoth,
    input: drafting ? source : null,
    hasDraft: (linking ? link : text).trim().length > 0,
    createOptions: { ...(use !== 'explore' && { use }), ...(authorPrivate && { authorPrivate }) },
  };
}
