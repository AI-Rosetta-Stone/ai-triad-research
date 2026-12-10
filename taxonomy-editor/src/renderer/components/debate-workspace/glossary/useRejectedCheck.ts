// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1783 (Design docs/ux/glossary-also-add-rejected-warning.md): the editor's rejected-name check. On Save for 'Also add' + Entity, before the write, the term and its
// aliases are checked against the rejected entities; a match shows the warning step, and no match (or a failed check, logged as a WARN) lets the save go on.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { RejectedMatch } from '../../../../../../lib/linkTargets/rejectedMatches';
import { buildRegistryAdd, type EditorForm } from './editorLogic';
import type { GlossaryBridge } from './glossaryBridge';

export function useRejectedCheck(bridge: GlossaryBridge | null, form: EditorForm): {
  rejected: RejectedMatch[] | null; checking: boolean; saveRef: RefObject<HTMLButtonElement | null>;
  /** Resolves true when the warning is now showing (the caller must not save yet). */
  check: () => Promise<boolean>; back: () => void;
} {
  const [rejected, setRejected] = useState<RejectedMatch[] | null>(null);
  const [checking, setChecking] = useState(false);
  const saveRef = useRef<HTMLButtonElement>(null);
  const wasWarning = useRef(false);
  // Back to the editor (or Esc) returns focus to Save.
  useEffect(() => { if (!rejected && wasWarning.current) saveRef.current?.focus({ preventScroll: true }); wasWarning.current = !!rejected; }, [rejected]);

  const check = async (): Promise<boolean> => {
    if (!bridge || buildRegistryAdd(form, 'check')?.kind !== 'entity') return false;
    setChecking(true);
    try {
      const matches = await bridge.rejectedMatches([form.term.trim(), ...form.aliases.map(a => a.trim()).filter(Boolean)]);
      if (matches.length === 0) return false;
      setRejected(matches);
      return true;
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      console.warn('[debate-glossary-editor] WARN fallback: the rejected-name check failed; saving without it', e);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary-editor', level: 'warn', message: 'The rejected-name check failed; the add went ahead without the warning (WARN: fallback)', error: { name: e.name, message: e.message, stack: e.stack } });
      return false;
    } finally { setChecking(false); }
  };
  return { rejected, checking, saveRef, check, back: () => setRejected(null) };
}
