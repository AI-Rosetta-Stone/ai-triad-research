// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1625: the link search of the Edit term editor. One request over every registry (searchLinkTargets), debounced 400 ms (first run at once),
// a stale-answer guard, the field as its own state (prefilled with the term; once typed in, a Term change no longer overwrites it).
// The server's safe preselect is applied until the admin chooses by hand. The catch records its error literally (ADR-003).
import { useCallback, useEffect, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { GlossaryLinkCapabilities, GlossaryLinkKind, LinkTargetGroup, LinkTargetRow } from '../../../bridge/debateGlossaryTypes';
import type { GlossaryBridge } from './glossaryBridge';
import { safePreselect } from './linkPickerLogic';

export type LinkSearchState = { kind: 'idle' } | { kind: 'searching' } | { kind: 'done' } | { kind: 'failed' };
export type LinkRef = { kind: GlossaryLinkKind; id: string };

export function useLinkSearch(o: {
  bridge: GlossaryBridge | null; term: string; aliases: readonly string[]; skipAuto: boolean;
  choseByHand: { current: boolean }; onPreselect: (link: LinkRef) => void;
}) {
  const { bridge, term, aliases, skipAuto, choseByHand, onPreselect } = o;
  const [state, setState] = useState<LinkSearchState>({ kind: 'idle' });
  const [groups, setGroups] = useState<LinkTargetGroup[]>([]);
  const [typed, setTyped] = useState<string | null>(null);
  const seq = useRef(0);
  const first = useRef(true);
  const aliasesRef = useRef(aliases);
  aliasesRef.current = aliases;
  const query = typed ?? term;

  const run = useCallback(async (q: string) => {
    const text = q.trim();
    if (!text || !bridge) { setGroups([]); setState({ kind: 'done' }); return; }
    const mine = ++seq.current;
    setState({ kind: 'searching' });
    try {
      const r = await bridge.searchLinkTargets({ term: text, aliases: [...aliasesRef.current] });
      if (mine !== seq.current) return;
      setGroups(r.groups);
      setState({ kind: 'done' });
      const pick = safePreselect(r.preselect, r.groups);
      if (pick && !choseByHand.current) onPreselect(pick);
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary-editor', level: 'error', message: 'Link search failed in the glossary editor', error: { name: e.name, message: e.message, stack: e.stack } });
      if (mine === seq.current) setState({ kind: 'failed' });
    }
  }, [bridge, choseByHand, onPreselect]);

  useEffect(() => {
    if (skipAuto) return;
    const delay = first.current ? 0 : 400;
    first.current = false;
    const t = setTimeout(() => { void run(query); }, delay);
    return () => clearTimeout(t);
  }, [query, run, skipAuto]);

  return { state, groups, query, setQuery: setTyped, run };
}

/** What this build lets a save do (link kinds, registry add). Null until known; a failed read leaves it null (the checkbox stays disabled). */
export function useLinkCapabilities(bridge: GlossaryBridge | null): GlossaryLinkCapabilities | null {
  const [caps, setCaps] = useState<GlossaryLinkCapabilities | null>(null);
  useEffect(() => {
    let live = true;
    bridge?.getLinkCapabilities().then(c => { if (live) setCaps(c); }).catch((err: unknown) => {
      const e = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary-editor', level: 'warn', message: 'Link capabilities did not load; registry add stays disabled (WARN: fallback)', error: { name: e.name, message: e.message, stack: e.stack } });
    });
    return () => { live = false; };
  }, [bridge]);
  return caps;
}

/** An exact or alias hit for the term in ONE registry (the duplicate check behind 'Also add'); null when none or not asked. */
export function useRegistryDuplicate(bridge: GlossaryBridge | null, kind: GlossaryLinkKind | null, term: string, aliases: readonly string[]): LinkTargetRow | null {
  const [hit, setHit] = useState<LinkTargetRow | null>(null);
  const key = aliases.join('|');
  useEffect(() => {
    setHit(null);
    const text = term.trim();
    if (!bridge || !kind || kind === 'lineage' || !text) return;
    let live = true;
    const t = setTimeout(() => {
      bridge.searchLinkTargets({ term: text, aliases: key ? key.split('|') : [] }).then(r => {
        const g = r.groups.find(x => x.kind === kind);
        const row = g && 'rows' in g ? g.rows.find(x => x.matchReason !== 'similar') : undefined;
        if (live) setHit(row ?? null);
      }).catch((err: unknown) => {
        const e = err instanceof Error ? err : new Error(String(err));
        getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary-editor', level: 'warn', message: 'Duplicate check failed; the save still checks (WARN: fallback)', error: { name: e.name, message: e.message, stack: e.stack } });
      });
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [bridge, kind, term, key]);
  return hit;
}
