// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The raw soul document for one camp or Skeptic variant (t/4200), now the 'For researchers' section of the
// Perspective profile dialog (t/1384, Advanced view only). Souls come from the browser-safe resolver.

import { useMemo } from 'react';
import { resolvePoverInfo } from '@lib/debate/tagSoulRegistry';
import { tagSoulFileName } from '@lib/schema/povTags';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { ActionableError } from '@lib/debate/errors';
import type { PovInfo, SpeakerId } from '@lib/debate/types';
import './SoulDocDialog.css';

type Speaker = Exclude<SpeakerId, 'user'>;

/** Taxonomy POV name → soul speaker key (identity map after the speaker rename). */
export const POV_TO_SPEAKER: Record<string, Speaker> = {
  accelerationist: 'accelerationist',
  safetyist: 'safetyist',
  skeptic: 'skeptic',
};

const BASE_TAB = '__base__';

// t/4534 ask 2 (Design copy call): a parse/schema error (the file exists but didn't load) is
// NOT "not found" — that label pointed at the wrong fix (adding a file that already exists).
// `ActionableError.problem` distinguishes them without string-matching the whole message; the
// registry's own "not found in registry" problem text (tagSoulRegistry.ts) is the one case that
// really is missing.
type TabContent = { soul: PovInfo } | { missing: string } | { loadError: string };

function resolveTab(speaker: Speaker, tabId: string): TabContent {
  if (tabId === BASE_TAB) return { soul: resolvePoverInfo(speaker).soul };
  try {
    // The mode only affects how debates use the tag, not the soul's content.
    return { soul: resolvePoverInfo(speaker, { tag: tabId, mode: 'scope' }).soul };
  } catch (err) {
    const notFound = err instanceof ActionableError && err.problem.startsWith('Tag soul not found in registry');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'soul-doc-dialog', level: 'warn',
      message: `Soul document ${notFound ? 'not found' : 'failed to load'} for ${speaker}:${tabId}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return notFound ? { missing: tagSoulFileName(speaker, tabId) } : { loadError: tagSoulFileName(speaker, tabId) };
  }
}

function SoulBody({ soul }: { soul: PovInfo }) {
  const rec = soul as unknown as Record<string, unknown>;
  const voice = rec.voice as Record<string, string> | undefined;
  const antiPatterns = rec.anti_patterns as string[] | undefined;
  const valueHierarchy = rec.value_hierarchy as string[] | undefined;
  const epistemicStance = rec.epistemic_stance as string[] | undefined;
  const boundaries = soul.boundaries ?? { hardcoded: [], softcoded: [] };
  return (
    <>
      <div className="soul-doc-personality">{soul.personality}</div>

      {voice && (
        <section className="soul-doc-section">
          <h3 className="soul-doc-section-title">Voice</h3>
          <div className="soul-doc-field"><strong>Disposition:</strong> {voice.disposition}</div>
          <div className="soul-doc-field"><strong>Style:</strong> {voice.style}</div>
          <div className="soul-doc-field"><strong>Reasoning:</strong> {voice.reasoning}</div>
          <div className="soul-doc-field"><strong>Evidence:</strong> {voice.evidence}</div>
          <div className="soul-doc-field"><strong>Signature:</strong> {voice.signature}</div>
        </section>
      )}

      {valueHierarchy && valueHierarchy.length > 0 && (
        <section className="soul-doc-section">
          <h3 className="soul-doc-section-title">Value Hierarchy</h3>
          <ol className="soul-doc-list">{valueHierarchy.map((v, i) => <li key={i}>{v}</li>)}</ol>
        </section>
      )}

      {epistemicStance && epistemicStance.length > 0 && (
        <section className="soul-doc-section">
          <h3 className="soul-doc-section-title">Epistemic Stance</h3>
          <ul className="soul-doc-list">{epistemicStance.map((s, i) => <li key={i}>{s}</li>)}</ul>
        </section>
      )}

      {(boundaries.hardcoded.length > 0 || boundaries.softcoded.length > 0) && (
        <section className="soul-doc-section">
          <h3 className="soul-doc-section-title">Boundaries</h3>
          {boundaries.hardcoded.length > 0 && (
            <div className="soul-doc-boundary-group">
              <div className="soul-doc-boundary-label soul-doc-boundary-label-hard">Identity (never concede)</div>
              <ul className="soul-doc-list">{boundaries.hardcoded.map((b, i) => <li key={i}>{b}</li>)}</ul>
            </div>
          )}
          {boundaries.softcoded.length > 0 && (
            <div>
              <div className="soul-doc-boundary-label soul-doc-boundary-label-soft">Default (can evolve)</div>
              <ul className="soul-doc-list">{boundaries.softcoded.map((b, i) => <li key={i}>{b}</li>)}</ul>
            </div>
          )}
        </section>
      )}

      {antiPatterns && antiPatterns.length > 0 && (
        <section>
          <h3 className="soul-doc-section-title">Anti-Patterns</h3>
          <ul className="soul-doc-list">{antiPatterns.map((a, i) => <li key={i}>{a}</li>)}</ul>
        </section>
      )}
    </>
  );
}

export interface SoulResearcherSectionProps {
  pov: string;
  /** A POV tag id (Skeptic: 'critical' | 'institutional'); absent shows the camp's base soul. */
  variant?: string;
}

export function SoulResearcherSection({ pov, variant }: SoulResearcherSectionProps) {
  const speaker = POV_TO_SPEAKER[pov.toLowerCase()];
  const content = useMemo(() => (speaker ? resolveTab(speaker, variant ?? BASE_TAB) : null), [speaker, variant]);
  if (!speaker || !content) return null;
  if ('soul' in content) return <SoulBody soul={content.soul} />;
  return 'missing' in content
    ? (
      <p className="soul-doc-missing" role="alert">
        Soul document not found: <code>{content.missing}</code>. Add it under <code>lib/debate/soul-docs/</code> and rebuild.
      </p>
    )
    : (
      <p className="soul-doc-missing" role="alert">
        Couldn't load this soul document (<code>{content.loadError}</code>). Check the flight-recorder entry for <code>soul-doc-dialog</code>.
      </p>
    );
}
