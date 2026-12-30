// t/1491 (t/1487 D, spec §3-§8): the sections below the hero. Copy comes from lib/electron-shared/introCopy.ts (Shared Lib, t/1488);
// nothing here is wording of our own except the labels the spec itself gives.
import { useEffect, useState } from 'react';
import { api, isElectronMode } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import {
  INTRO_CODA, HOME_CODA_BDI, HOME_MORE_WAYS, HOME_PERSONAS,
} from '@lib/electron-shared/introCopy';
import { goToPath } from '../../navigation/restore';
import { pageAddress } from '../../lib/siteAddress'; // t/2177: a copied or ctrl-clicked link keeps the page's topic prefix
import { DocLink } from '../shared/TheoryLink'; // t/2479: the footer's docs-folder link (url form: DocLink's docPath builds a /blob/ address)
import { useTopic } from '../../topic/TopicProvider';
import { useIntroCopy } from '../../topic/useIntroCopy';
import { campColorRef, campTintRef } from '../../topic/campColors';
import { defaultCampPrefix } from '../../navigation/campTabs';
import { useChatStore } from '../../hooks/useChatStore';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { loadHomeDebate, type HomeDebate } from './homeDebateData';
import { pickFeatured, type FeaturedCard, type FeaturedRow } from './homeFeatured';
import { useHomeConfig } from './useHomeConfig';
import { useIsAdmin } from '../../hooks/useIsAdmin';
import { refreshClientConfig } from '../../lib/clientConfig';
import { FeaturedEditor } from './FeaturedEditor';
import { HOME_PERSPECTIVES_ID } from './homeSlots';

/** The AI topic's explicit token names, so the theme-token scan sees real references; another topic's camps use campColorRef. */
const CAMP_VARS = {
  acc: { color: 'var(--color-acc)', tint: 'var(--tint-acc)' },
  saf: { color: 'var(--color-saf)', tint: 'var(--tint-saf)' },
  skp: { color: 'var(--color-skp)', tint: 'var(--tint-skp)' },
} as const;
type CampKey = 'accelerationist' | 'safetyist' | 'skeptic';

/** A real link that navigates in the app on a plain click and still opens in a new tab on ctrl/cmd-click. */
function AppLink({ path, className = 'home-link', children, onGo }: { path: string; className?: string; children: React.ReactNode; onGo?: () => void }) {
  const topic = useTopic();
  return (
    <a className={className} href={pageAddress(path)} onClick={(e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      onGo?.();
      goToPath(topic, path);
    }}>{children}</a>
  );
}

export function HomePerspectives() {
  const topic = useTopic();
  const { fields, isAiTopic } = useIntroCopy();
  const voices = fields.voices;
  if (!voices) return null; // t/3130: a topic with no voices of its own shows no block; none is invented
  return (
    <section className="home-section" id={HOME_PERSPECTIVES_ID} aria-labelledby="home-perspectives-label">
      <h2 className="home-section-label" id="home-perspectives-label">Meet the perspectives</h2>
      {fields.sampleQuestion && <p className="home-question">&ldquo;{fields.sampleQuestion}&rdquo;</p>}
      <ul className="home-voices">
        {topic.camps.map((camp) => {
          const own = isAiTopic ? CAMP_VARS[camp.prefix as keyof typeof CAMP_VARS] : undefined;
          const style = { borderLeftColor: own?.color ?? campColorRef(camp.prefix), background: own?.tint ?? campTintRef(camp.prefix) };
          return (
            <li key={camp.key} className="home-voice" style={style}>
              <span className="home-voice-name" data-camp={camp.prefix}>{camp.label}</span>
              <span className="home-voice-line">{voices[camp.key]}</span>
              <span className="home-voice-links">
                <AppLink path="/chat" onGo={() => useChatStore.getState().requestNewChat({ camp: camp.key as CampKey })}>Chat with this camp</AppLink>
                <AppLink path={`/taxonomy/${camp.prefix}`}>What it believes</AppLink>
              </span>
            </li>
          );
        })}
      </ul>
      {isAiTopic && (
        <p className="home-coda">
          {INTRO_CODA.map((seg, i) => (seg.strong ? <strong key={i}>{seg.text}</strong> : seg.text))}{' '}{HOME_CODA_BDI}
        </p>
      )}
    </section>
  );
}

export function HomeSynthesis() {
  const { synthesisDebateId } = useHomeConfig();
  const topic = useTopic(); // t/2778: the debate's camps come from this document's topic
  const [debate, setDebate] = useState<HomeDebate | null>(null);
  useEffect(() => {
    setDebate(null);
    if (!synthesisDebateId) return undefined;
    let cancelled = false;
    void loadHomeDebate(synthesisDebateId, topic).then((d) => { if (!cancelled) setDebate(d); });
    return () => { cancelled = true; };
  }, [synthesisDebateId, topic]);
  const view = debate?.synthesis;
  if (!debate || !view) return null; // missing id, not found, or no synthesis: hidden (a WARN was logged), never an error
  const crux = view.bottomLine.decisiveCrux;
  const common = view.agreements.items[0];
  return (
    <section className="home-section" aria-labelledby="home-synthesis-label">
      <h2 className="home-section-label" id="home-synthesis-label">What a debate gives you</h2>
      <div className="home-card">
        <h3 className="home-card-title">{debate.title}</h3>
        <p className="home-meta">{debate.turns} turns{debate.date ? ` · ${debate.date}` : ''}</p>
        {common && <p className="home-synth-row"><strong>Common ground.</strong> {common}</p>}
        {crux && <p className="home-synth-row"><strong>The decisive crux.</strong> {crux}</p>}
        {view.disputes.length > 0 && (
          <ul className="home-disputes">
            {view.disputes.map(d => (
              <li key={d.n} className="home-dispute">
                <span className="home-dispute-point">{d.point}</span>
                {d.type && <span className="home-dispute-type">{d.type.label}</span>}
                {(d.whatWouldChange ?? d.resolvability) && <span className="home-dispute-settle">{d.whatWouldChange ?? d.resolvability}</span>}
              </li>
            ))}
          </ul>
        )}
        {view.bottomLine.settle.length > 0 && (
          <p className="home-meta">{view.bottomLine.settle.map(s => `${s.type}: ${s.action}`).join(' · ')}</p>
        )}
        <AppLink path={`/debate/${encodeURIComponent(debate.id)}?community=1&from=home`}>Open this debate and its transcript</AppLink>
      </div>
    </section>
  );
}

export function HomeMoreWays() {
  const { isAiTopic } = useIntroCopy();
  const openSettings = useSettingsDialog(s => s.open);
  const topic = useTopic();
  const paths = ['/chat', '/opeds', `/taxonomy/${defaultCampPrefix(topic)}`]; // t/2713: the topic's first camp
  return (
    <section className="home-section" aria-labelledby="home-more-label">
      <h2 className="home-section-label" id="home-more-label">More ways to work</h2>
      <div className="home-grid">
        {HOME_MORE_WAYS.map((w, i) => (
          <AppLink key={w.title} path={paths[i]} className="home-card home-card-link">
            <span className="home-card-title">{w.title}</span>
            <span className="home-card-body">{w.body}</span>
          </AppLink>
        ))}
      </div>
      <p className="home-underhood">
        Under the hood:{' '}
        {isAiTopic && (
          <>
            <a className="home-link" href="https://github.com/AI-Rosetta-Stone/ai-triad-data" onClick={(e) => { e.preventDefault(); void api.openExternal('https://github.com/AI-Rosetta-Stone/ai-triad-data'); }}>Download the dataset on GitHub</a>
            {' · '}
          </>
        )}
        <button type="button" className="home-link home-link-button" onClick={() => openSettings('apiKeys')}>Bring your own AI key</button>
      </p>
    </section>
  );
}

export function HomePersonas({ onDebate }: { onDebate: () => void }) {
  const [selected, setSelected] = useState(0);
  const { fields: { audiences }, isAiTopic } = useIntroCopy();
  if (!audiences) return null;
  const persona = audiences[selected] ?? audiences[0];
  // t/3772: a button that names a use opens New debate with it chosen; the others go to the debate box.
  const start = () => {
    // The topic's copy carries no use (the intro file has no such field), so the AI topic's buttons are matched to their constants; another topic's name none.
    const use = isAiTopic ? HOME_PERSONAS.find(p => p.label === persona.label)?.use : undefined;
    if (!use) { onDebate(); return; }
    useDebateStore.getState().requestNewDebate({ use });
    useTaxonomyStore.getState().setActiveTab('debate');
  };
  return (
    <section className="home-section" aria-labelledby="home-personas-label">
      <h2 className="home-section-label" id="home-personas-label">What would I use it for?</h2>
      <div className="home-personas" role="group" aria-labelledby="home-personas-label">
        {audiences.map((p, i) => (
          <button key={p.label} type="button" className="home-chip home-persona" aria-pressed={i === selected} onClick={() => setSelected(i)}>{p.label}</button>
        ))}
      </div>
      <div className="home-persona-body" aria-live="polite">
        <p className="home-persona-sentence">{persona.sentence}</p>
        <button type="button" className="home-btn-primary home-persona-cta" onClick={start}>{persona.cta}</button>
      </div>
    </section>
  );
}

export function HomeFeatured() {
  const { featuredDebateIds } = useHomeConfig();
  const [cards, setCards] = useState<FeaturedCard[]>([]);
  // t/1708 (PI D-95): the editor is for the hosted web build only. The setting lives in the runtime config, which the desktop skips and has no admin session for.
  const canEdit = useIsAdmin() && !isElectronMode();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState('');
  const poolKey = featuredDebateIds.join(',');
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const rows = await api.listCommunityDebates();
        if (!cancelled) setCards(pickFeatured(Array.isArray(rows) ? (rows as FeaturedRow[]) : [], poolKey ? poolKey.split(',') : []));
      } catch (err) {
        if (!cancelled) setCards([]);
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'home', level: 'warn',
          message: 'Home: the community debate list failed to load; Featured debates is hidden (WARN: fallback to hide)',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
      }
    })();
    return () => { cancelled = true; };
  }, [poolKey]);
  if (cards.length === 0 && !canEdit) return null;
  return (
    <section className="home-section" aria-labelledby="home-featured-label">
      <div className="home-featured-head">
        <h2 className="home-section-label" id="home-featured-label">Featured debates</h2>
        {canEdit && <button type="button" className="home-btn-secondary" aria-label="Edit featured debates" onClick={() => { setSaved(''); setEditing(true); }}>Edit</button>}
      </div>
      {canEdit && cards.length === 0 && <p className="home-meta">No featured debates available. Use Edit to choose up to three.</p>}
      <span className="home-featured-saved" role="status">{saved}</span>
      {editing && (
        <FeaturedEditor
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); setSaved('Featured debates saved'); void refreshClientConfig(); }}
        />
      )}
      <div className="home-grid">
        {cards.map(c => (
          <AppLink key={c.id} path={`/debate/${encodeURIComponent(c.id)}?community=1&from=home`} className="home-card home-card-link">
            <span className="home-card-title">{c.title}</span>
            <span className="home-meta">3 camps{c.turns !== null ? ` · ${c.turns} turns` : ''}{c.date ? ` · ${c.date}` : ''}</span>
          </AppLink>
        ))}
      </div>
      <AppLink path="/debate">Browse all community debates</AppLink>
    </section>
  );
}

export function HomeFooter() {
  const ext = (url: string) => (e: React.MouseEvent) => { e.preventDefault(); void api.openExternal(url); };
  return (
    <footer className="home-footer">
      <p className="home-footer-name">AI Triad Research · Berkman Klein Center for Internet &amp; Society</p>
      <p className="home-footer-links">
        <a className="home-link" href="https://jsnover.com/Survey" onClick={ext('https://jsnover.com/Survey')}>Tried it? Take the 3-minute survey</a>
        <DocLink className="home-link" url="https://github.com/AI-Rosetta-Stone/ai-triad-research/tree/main/docs" text="Documentation" />
        <a className="home-link" href="https://github.com/AI-Rosetta-Stone/ai-triad-research" onClick={ext('https://github.com/AI-Rosetta-Stone/ai-triad-research')}>GitHub</a>
      </p>
    </footer>
  );
}
