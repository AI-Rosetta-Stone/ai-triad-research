// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1384 (Design spec t/1384#1): the Perspective profile, plain language, in Simple and Advanced view alike.
// Text comes from lib/electron-shared/perspectiveProfiles (Comp-Linguist's wording; nothing is edited here).
// Advanced view adds a closing 'For researchers' section with the raw soul document.

import { useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import {
  getPerspectiveProfile, PERSPECTIVE_PROFILE_SUBTITLE,
  type PerspectiveCamp, type PerspectiveProfile, type SkepticVariant,
} from '@lib/electron-shared/perspectiveProfiles';
import { usePreferencesStore } from '../../store/preferencesStore';
import { useDialog } from '../shared/useDialog';
import { SoulResearcherSection } from '../taxonomy/SoulDocDialog';
import './PerspectiveProfileDialog.css';

const CAMP_NAME: Record<PerspectiveCamp, string> = { accelerationist: 'Accelerationist', safetyist: 'Safetyist', skeptic: 'Skeptic' };
const CAMP_VAR: Record<PerspectiveCamp, string> = { accelerationist: '--color-acc', safetyist: '--color-saf', skeptic: '--color-skp' };
const VARIANT_NAME: Record<SkepticVariant, string> = { critical: 'Critical', institutional: 'Institutional' };
const SEGMENTS: Array<SkepticVariant | undefined> = [undefined, 'critical', 'institutional'];

/** Desktop opens every section; at 500 px and narrower they start closed (Design t/1384#1 §4). */
const startsOpen = (): boolean => typeof window === 'undefined' || !window.matchMedia || !window.matchMedia('(max-width: 500px)').matches;

interface SectionDef { key: string; title: string; body: (p: PerspectiveProfile) => ReactElement }

const SECTIONS: SectionDef[] = [
  { key: 'who', title: 'Who they are', body: p => <p>{p.whoTheyAre}</p> },
  { key: 'care', title: 'What they care about', body: p => <p>{p.whatTheyCareAbout}</p> },
  {
    key: 'argue', title: 'How they argue',
    body: p => (
      <>
        <p>{p.howTheyArgue}</p>
        <p className="pp-sample-label">How they might put it</p>
        <blockquote className="pp-sample">{p.howTheyMightPutIt}</blockquote>
      </>
    ),
  },
  { key: 'wont', title: 'What they will not do', body: p => <ul>{p.whatTheyWillNotDo.map(s => <li key={s}>{s}</li>)}</ul> },
  { key: 'shift', title: 'Where they can shift', body: p => <ul>{p.whereTheyCanShift.map(s => <li key={s}>{s}</li>)}</ul> },
];

export interface PerspectiveProfileDialogProps {
  camp: PerspectiveCamp;
  initialVariant?: SkepticVariant;
  onClose: () => void;
}

export function PerspectiveProfileDialog({ camp, initialVariant, onClose }: PerspectiveProfileDialogProps) {
  const [variant, setVariant] = useState<SkepticVariant | undefined>(initialVariant);
  const [open, setOpen] = useState<Record<string, boolean>>(() => Object.fromEntries(SECTIONS.map(s => [s.key, startsOpen()])));
  const viewMode = usePreferencesStore(state => state.viewMode);
  const closeRef = useRef<HTMLButtonElement>(null);
  const segRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const { dialogRef, titleId } = useDialog({ onCancel: onClose, initialFocusRef: closeRef });
  const uid = useId();

  const profile = getPerspectiveProfile(camp, variant);
  const title = `${CAMP_NAME[camp]} perspective profile`;

  const onSegKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = (i + step + SEGMENTS.length) % SEGMENTS.length;
    setVariant(SEGMENTS[next]);
    segRefs.current[next]?.focus();
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div ref={dialogRef} className="pp-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={e => e.stopPropagation()}>
        <div className="pp-header">
          <span className="pp-dot" style={{ background: `var(${CAMP_VAR[camp]})` }} aria-hidden="true" />
          <div className="pp-heading">
            <h2 className="pp-title" id={titleId}>{title}</h2>
            <p className="pp-subtitle">{PERSPECTIVE_PROFILE_SUBTITLE}</p>
          </div>
          <button ref={closeRef} type="button" className="btn btn-ghost pp-close" onClick={onClose} aria-label="Close">&times;</button>
        </div>

        <div className="pp-body">
          {camp === 'skeptic' && (
            <div className="pp-segments" role="radiogroup" aria-label="Skeptic variant">
              {SEGMENTS.map((v, i) => {
                const checked = v === variant;
                return (
                  <button
                    key={v ?? 'base'}
                    ref={el => { segRefs.current[i] = el; }}
                    type="button" role="radio" aria-checked={checked}
                    tabIndex={checked ? 0 : -1}
                    className={`pp-segment${checked ? ' active' : ''}`}
                    onClick={() => setVariant(v)}
                    onKeyDown={e => onSegKey(e, i)}
                  >
                    {v ? VARIANT_NAME[v] : 'Skeptic'}
                  </button>
                );
              })}
            </div>
          )}

          <p className="pp-summary">{profile.summary}</p>
          <p className="pp-line"><strong>How they argue: </strong>{profile.howTheyArgueLine}</p>

          {SECTIONS.map(s => {
            const isOpen = open[s.key];
            const panelId = `${uid}-${s.key}`;
            return (
              <section key={s.key} className="pp-section">
                <h3 className="pp-section-heading">
                  <button type="button" className="pp-section-toggle" aria-expanded={isOpen} aria-controls={panelId}
                    onClick={() => setOpen(o => ({ ...o, [s.key]: !o[s.key] }))}>
                    <span className="pp-chevron" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                    {s.title}
                  </button>
                </h3>
                <div id={panelId} className="pp-section-body" hidden={!isOpen}>{s.body(profile)}</div>
              </section>
            );
          })}

          <p className="pp-honesty">{profile.honesty}</p>

          {viewMode === 'advanced' && (
            <section className="pp-researchers">
              <h3 className="pp-researchers-title">For researchers</h3>
              <SoulResearcherSection pov={camp} variant={variant} />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
