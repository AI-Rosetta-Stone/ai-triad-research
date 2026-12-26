// t/1491 (t/1487 D, spec §2): the hero. A topic textarea, starter chips, Attach a document / Use a URL, the free-tier line
// (only when the shared free key serves this visitor) and 'Start the debate'. Everything opens New Debate through the
// debate store's pendingNewDebate signal; DebateTab runs the quota pre-check and opens the dialog.
import { forwardRef, useState } from 'react';
import {
  HOME_HERO_LABEL, HOME_HERO_PLACEHOLDER,
} from '@lib/electron-shared/introCopy';
import { useIntroCopy } from '../../topic/useIntroCopy';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { useServedByFreePool } from '../shared/FreeTierDisclosure';
import { HOME_FREE_TIER_LINE } from '../shared/freeTierDisclosureCopy';
import { DocumentsMissingNote } from './DocumentsMissingNote';
import './HomeHero.css';

export const HomeHero = forwardRef<HTMLTextAreaElement>(function HomeHero(_props, textareaRef) {
  const [topic, setTopic] = useState('');
  const [missing, setMissing] = useState(false);
  const { fields, neutral, isAiTopic } = useIntroCopy(); // t/3130: the open topic's copy
  const starters = fields.starters ?? [];
  const openSettings = useSettingsDialog(s => s.open);
  const served = useServedByFreePool(import.meta.env.VITE_TARGET === 'web');

  const open = (req: { topic?: string; sourceType?: 'document' | 'url' }) => {
    useDebateStore.getState().requestNewDebate(req);
    useTaxonomyStore.getState().setActiveTab('debate');
  };
  const focusTopic = () => (textareaRef as React.RefObject<HTMLTextAreaElement | null> | null)?.current?.focus();
  const start = () => {
    if (topic.trim() === '') { setMissing(true); focusTopic(); return; }
    open({ topic: topic.trim() });
  };

  return (
    <section className="home-hero" aria-labelledby="home-hero-title">
      <h1 className="home-hero-title" id="home-hero-title">{fields.heroTitle}</h1>
      <p className="home-hero-body">{fields.heroBody}</p>
      <DocumentsMissingNote />
      <div className="home-hero-card">
        <label className="home-hero-label" htmlFor="home-hero-topic">{HOME_HERO_LABEL}</label>
        <textarea
          id="home-hero-topic" ref={textareaRef} className="home-hero-topic" rows={3}
          placeholder={isAiTopic ? HOME_HERO_PLACEHOLDER : neutral.opedPlaceholder} value={topic}
          aria-describedby={missing ? 'home-hero-missing' : undefined} aria-invalid={missing || undefined}
          onChange={(e) => { setTopic(e.target.value); if (missing) setMissing(false); }}
        />
        {missing && <p className="home-hero-missing" id="home-hero-missing" role="alert">Type a question or attach a document</p>}
        <div className="home-hero-row">
          <span className="home-hero-row-label">Or debate a source:</span>
          <button type="button" className="home-chip" onClick={() => open({ topic: topic.trim() || undefined, sourceType: 'document' })}>Attach a document</button>
          <button type="button" className="home-chip" onClick={() => open({ topic: topic.trim() || undefined, sourceType: 'url' })}>Use a URL</button>
        </div>
        {starters.length > 0 && (
          <div className="home-hero-row">
            <span className="home-hero-row-label">Try:</span>
            {starters.slice(0, 3).map(text => (
              <button key={text} type="button" className="home-chip" onClick={() => { setTopic(text); setMissing(false); focusTopic(); }}>{text}</button>
            ))}
          </div>
        )}
        <div className="home-hero-foot">
          {served === true
            ? (
              <p className="home-hero-freetier">
                {HOME_FREE_TIER_LINE.before}
                <button type="button" className="home-inline-link" onClick={() => openSettings('apiKeys')}>{HOME_FREE_TIER_LINE.link}</button>
                {HOME_FREE_TIER_LINE.after}
              </p>
            )
            : <span />}
          <button type="button" className="home-btn-primary home-hero-start" onClick={start}>Start the debate</button>
        </div>
      </div>
    </section>
  );
});
