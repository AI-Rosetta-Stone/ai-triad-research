// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Render layer for stored entity-name mentions (t/1898 §4.2). `useContainerMentions`
// fetches a container's mentions via the bridge (t/1901); `MentionField` renders one
// field's NFC text with `.ref-link` buttons over the mention spans — reusing the exact
// ref-link click pattern (parseEntityRef → setSelectedRef → DetailPane) and the single
// `.ref-link` treatment (no per-kind color; kind via data-ref-kind + aria-label).

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '@bridge';
import type { EntityRef } from '@lib/entities/types';
import type { Mention } from '@lib/entities/mentionTypes';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTopic } from '../../topic/TopicProvider';
import { buildFieldSegments, type ContainerField, type MentionSegment, type ReconstructedContainer } from './mentionText';
import './refLinkifyPlugin.css'; // MentionField hard-codes `.ref-link` without going through the plugin; this is the ONLY thing styling NodeDetail's mention links once the global leak is removed (t/1907, TL2 p/287#3)

/**
 * Fetch a container's stored mentions. Absence, an unwired desktop transport, or any
 * network error all degrade to `[]` (the reading flow renders as plain text — never a
 * broken link or a spinner) while recording a `system.error` (ADR-003). `null` container
 * id (nothing to fetch) short-circuits to `[]`.
 */
export function useContainerMentions(containerId: string | null): Mention[] {
  const [mentions, setMentions] = useState<Mention[]>([]);
  useEffect(() => {
    if (!containerId) { setMentions([]); return; }
    let cancelled = false;
    void api.getContainerMentions(containerId)
      .then(cm => { if (!cancelled) setMentions(cm?.mentions ?? []); })
      .catch((err: unknown) => {
        if (cancelled) return;
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'useContainerMentions', level: 'error',
          message: `Failed to load mentions for "${containerId}"`,
          error: { name: err instanceof Error ? err.name : 'Error', message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined },
        });
        setMentions([]); // plain text, no links — safe degrade
      });
    return () => { cancelled = true; };
  }, [containerId]);
  return mentions;
}

function kindLabel(kind: EntityRef['kind']): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

/**
 * The single `.ref-link` treatment for a stored mention span (no per-kind color; kind via
 * `data-ref-kind` + aria-label). Shared by `MentionField` and by `HighlightedField`'s
 * read-only formatted render (t/1908), so both reading surfaces render byte-identical links.
 * `stopPropagation` keeps a click inside the link from bubbling to a row/card handler.
 */
export function RefLinkButton({ text, refKind, onSelect }: {
  text: string;
  refKind: EntityRef['kind'];
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="ref-link"
      data-ref-kind={refKind}
      aria-label={`${kindLabel(refKind)}: ${text} — open details`}
      onClick={e => { e.stopPropagation(); onSelect(); }}
    >
      {text}
    </button>
  );
}

/**
 * Render one reconstructed field's text with its mentions linkified. Renders the field's
 * **NFC** text (`field.text`) so offsets stay valid; visually identical to the raw field
 * by canonical equivalence. A field with no mentions is a single plain text node.
 */
export function MentionField({ field, mentions, onSelectRef }: {
  field: ContainerField;
  mentions: Mention[];
  onSelectRef: (ref: EntityRef) => void;
}) {
  const topic = useTopic();
  const segments = useMemo(() => buildFieldSegments(topic, field, mentions), [topic, field, mentions]);
  return (
    <>
      {segments.map((seg, i) => seg.ref
        ? <RefLinkButton key={i} text={seg.text} refKind={seg.ref.kind} onSelect={() => onSelectRef(seg.ref!)} />
        : <span key={i}>{seg.text}</span>)}
    </>
  );
}

/**
 * Lower-level kit for a reading surface: one `useContainerMentions` fetch, exposing both a
 * `renderField(fieldName, fallback)` (linkifies a reconstructed field, or `fallback` when
 * absent) and a `segmentsFor(fieldName)` (the field's render segments — for callers that
 * must interleave mentions with their own formatting, e.g. `HighlightedTextarea` composing
 * search-highlight + bold ranges, t/1908). Clicks route through the shared `onSelectRef`
 * (debate store `setSelectedRef` → DetailPane), the same routing as inline ref-links.
 */
export interface ContainerMentionKit {
  mentions: Mention[];
  onSelectRef: (ref: EntityRef) => void;
  renderField: (fieldName: string, fallback: string) => ReactNode;
  segmentsFor: (fieldName: string) => MentionSegment[];
}

export function useContainerMentionKit(
  containerId: string | null,
  container: ReconstructedContainer,
): ContainerMentionKit {
  const topic = useTopic();
  const mentions = useContainerMentions(containerId);
  const onSelectRef = useCallback((ref: EntityRef) => useDebateStore.getState().setSelectedRef(ref), []);
  const renderField = useCallback((fieldName: string, fallback: string): ReactNode => {
    const field = container.fields.find(f => f.name === fieldName);
    return field
      ? <MentionField field={field} mentions={mentions} onSelectRef={onSelectRef} />
      : fallback;
  }, [container, mentions, onSelectRef]);
  const segmentsFor = useCallback((fieldName: string): MentionSegment[] => {
    const field = container.fields.find(f => f.name === fieldName);
    return field ? buildFieldSegments(topic, field, mentions) : [];
  }, [topic, container, mentions]);
  return { mentions, onSelectRef, renderField, segmentsFor };
}

/**
 * Ergonomic kit entry point for a reading surface: returns a `renderField(fieldName,
 * fallback)` that linkifies that reconstructed field. This is the frozen kit API the
 * per-owner surface integrations (SituationDetail, FactsPanel) reuse — a thin wrapper over
 * `useContainerMentionKit`.
 */
export function useMentionRenderer(
  containerId: string | null,
  container: ReconstructedContainer,
): (fieldName: string, fallback: string) => ReactNode {
  return useContainerMentionKit(containerId, container).renderField;
}
