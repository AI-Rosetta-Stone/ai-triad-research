// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4543: the Rosetta Stone tool — every launch opens here (PI decision, t/4541#1, approved
// mockup t/4542). Replaces the retired OnboardingTour overlay: the same content now persists
// as a landing view instead of interrupting the app once per session.

import { POV_META } from '@lib/electron-shared/povMeta';
import {
  INTRO_TITLE, INTRO_TAGLINE_LINES, INTRO_QUESTION, INTRO_VOICES, INTRO_CODA,
  HOME_INTRO, HOME_HOW_IT_WORKS, HOME_SPECIMEN_LINK, HOME_ASK_YOUR_OWN,
} from '@lib/electron-shared/introCopy';
import { useState } from 'react';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { goToPath } from '../navigation/restore';
import { HOME_REPLAY_PATH, markOpenedFromHome } from './homeReplay';
import { useSettingsDialog } from '../hooks/useSettingsDialog';
import { api } from '@bridge';
import './RosettaStoneTab.css';

// t/1192 (t/1178 Home): the featured closed debate the specimen link opens, a community debate Comp-Linguist picked for an
// anonymous reader (TL p/10#546, t/1194). One named constant, so the pick changes in one place.
export { HOME_REPLAY_PATH };

// t/1192: steps 1 and 2 only until the claim-to-source link ships on prod (PI F3 decision 6; t/1196). Step 3, Explore, is
// in HOME_HOW_IT_WORKS already; it is added here when the TL says so.
const HOME_STEPS_SHOWN = 2;

// t/1192: the task cards (the tools), then the quieter 'More' row of the three that are not tasks.
const TASK_CARD_IDS = ['chat', 'opeds', 'inquiry', 'debate', 'taxonomy'];

const WHO_FOR_SUMMARY = 'Policy makers, journalists, researchers, analysts, AI lab teams, educators, grant-makers';

// t/1192: the card that opens Debate is the route Home sends people to, so it alone carries 'Start here'.
const START_HERE_CARD_ID = 'debate';

interface FeatureCard {
  id: string;
  heading: string;
  body: string;
  cta: string;
  image?: { src: string; alt: string };
  onOpen: () => void;
}

// t/4543: root-absolute '/onboarding/...' strings resolve against the filesystem root under
// Electron's file:// `loadFile` (base: './' per vite.config.ts) — a latent bug in the retired
// OnboardingTour that never surfaced because it was only exercised against the localhost dev
// server. BASE_URL composes correctly for both the web ('/') and Electron ('./') builds.
const publicAsset = (path: string) => `${import.meta.env.BASE_URL}${path}`;

export function RosettaStoneTab() {
  const setActiveTab = useTaxonomyStore(s => s.setActiveTab);
  const openSettings = useSettingsDialog(s => s.open);

  // Order matches the left rail (t/4535, t/4543) — Chat, Op-Ed Studies, Ask a Question,
  // Debate, Taxonomy — with Bring Your Own AI Key kept last even though it has no rail
  // icon of its own (PI note, t/4542#1).
  const cards: FeatureCard[] = [
    {
      id: 'chat',
      heading: 'Chat with Perspectives',
      body: "One-on-one conversation with any perspective. Use Brainstorm mode to explore ideas, Inform mode to learn a position's reasoning, or Decide mode to work through a specific question.",
      cta: 'Open Chat',
      image: { src: publicAsset('onboarding/onboarding-chat.png'), alt: 'Chat interface showing a conversation with a perspective and mode selector' },
      onOpen: () => setActiveTab('chat'),
    },
    {
      id: 'opeds',
      heading: 'Op-Ed Studies',
      body: 'Generate an op-ed from any perspective, styled after a real outlet — The Washington Post, The New York Times, The Wall Street Journal — with that outlet’s length and framing built in. Open, export, or share from your My / Community library.',
      cta: 'Open Op-Ed Studies',
      image: { src: publicAsset('onboarding/onboarding-opeds.png'), alt: 'Op-ed reader showing an Accelerationist piece with perspective tabs and the outlet byline' },
      onOpen: () => setActiveTab('opeds'),
    },
    {
      id: 'inquiry',
      heading: 'Ask a Question',
      body: 'Ask a plain-language research question and get a grounded answer broken out by perspective — Accelerationist, Safetyist, Skeptic — with the full debate replay one click away.',
      cta: 'Open Ask a Question',
      image: { src: publicAsset('onboarding/onboarding-inquiry.png'), alt: 'New question dialog showing a research question box and model options' },
      onOpen: () => setActiveTab('inquiry'),
    },
    {
      id: 'debate',
      heading: 'Run AI Debates',
      body: 'Stage structured debates between AI-powered characters who argue from each perspective. Choose a topic, select debaters, and watch them engage in real-time.',
      cta: 'Open Debate',
      image: { src: publicAsset('onboarding/onboarding-debate.png'), alt: 'New debate dialog showing the topic field, fidelity presets, and the three perspectives selected' },
      onOpen: () => setActiveTab('debate'),
    },
    {
      id: 'taxonomy',
      heading: 'Explore the Taxonomy',
      body: 'Browse three distinct perspectives on AI policy — Accelerationist, Safetyist, and Skeptic. Each perspective is organized into Beliefs, Desires, and Intentions. Select any item for its full description, related nodes, and source evidence.',
      cta: 'Open Taxonomy',
      image: { src: publicAsset('onboarding/onboarding-taxonomy.png'), alt: 'Taxonomy editor showing the Safetyist perspective with Desires category expanded' },
      onOpen: () => setActiveTab('accelerationist'),
    },
    {
      id: 'dataset',
      heading: 'Download Dataset',
      body: 'Everything behind this site, including the taxonomy, source summaries, debates and embeddings, is public on GitHub. Clone or download the dataset to run your own analyses, check our work, or build on it.',
      cta: 'Open GitHub',
      image: { src: publicAsset('onboarding/onboarding-dataset.png'), alt: 'GitHub repository page for AI-Rosetta-Stone / ai-triad-data' },
      onOpen: () => { void api.openExternal('https://github.com/AI-Rosetta-Stone/ai-triad-data'); },
    },
    {
      id: 'settings',
      heading: 'Bring Your Own AI Key',
      body: 'AI features work out of the box on a shared, rate-limited key. Add your own in Settings to choose your model, switch backends, and remove the limits.',
      cta: 'Open Settings',
      image: { src: publicAsset('onboarding/onboarding-settings.png'), alt: 'Settings dialog showing the API Keys panel with a Google Gemini API key field' },
      onOpen: () => openSettings('apiKeys'),
    },
    // PI request (2026-11-05): last, because it asks for feedback after the reader has used the tool.
    {
      id: 'survey',
      heading: 'User Survey',
      body: 'Once you’ve tried the tool, please help the project by filling out a short survey (about 3–4 minutes). Your feedback shapes what we improve next.',
      cta: 'Take the Survey',
      image: { src: publicAsset('onboarding/onboarding-survey.png'), alt: 'Survey form titled “AI Rosetta Stone — System Demonstration Feedback”' },
      onOpen: () => { void api.openExternal('https://jsnover.com/Survey'); },
    },
  ];

  // t/1192 (Design p/25#526): a real link, so it can be opened in a new tab or copied; a plain click navigates in the app.
  const openReplay = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    markOpenedFromHome();
    goToPath(HOME_REPLAY_PATH);
  };
  const taskCards = cards.filter(c => TASK_CARD_IDS.includes(c.id));
  const moreCards = cards.filter(c => !TASK_CARD_IDS.includes(c.id));

  return (
    <div className="rosetta-tab">
      <div className="rosetta-tab-inner">
        <div className="rosetta-tab-hero">
          <h1 className="rosetta-tab-title">{INTRO_TITLE}</h1>
          <p className="rosetta-tab-tagline">
            {INTRO_TAGLINE_LINES.map((segments, i) => (
              // t/4739: .rosetta-tab-tagline span { display: block } sets each LINE's own
              // wrapping — a per-segment <span> here would pick up the same rule and stack
              // words vertically, so a strong segment renders as <strong>, everything else as
              // a bare text node (React renders seg.text as-is; no wrapper needed).
              <span key={i}>
                {segments.map((seg, j) => (seg.strong ? <strong key={j}>{seg.text}</strong> : seg.text))}
              </span>
            ))}
          </p>
        </div>

        <p className="rosetta-tab-intro">{HOME_INTRO}</p>

        <HowItWorks />

        <div className="rosetta-tab-specimen">
          <p className="rosetta-tab-question">&ldquo;{INTRO_QUESTION}&rdquo;</p>
          <ul className="rosetta-tab-voices">
            {INTRO_VOICES.map(({ pov, line }) => {
              const meta = POV_META[pov];
              const color = `var(${meta.cssVar}, ${meta.color})`;
              return (
                <li key={pov} className="rosetta-tab-voice">
                  <span className="rosetta-tab-voice-dot" style={{ background: color }} aria-hidden="true" />
                  <span className="rosetta-tab-voice-name" style={{ color }}>{meta.label}</span>
                  <span className="rosetta-tab-voice-line">{line}</span>
                </li>
              );
            })}
          </ul>
          <p className="rosetta-tab-specimen-coda">
            {INTRO_CODA.map((seg, i) => (seg.strong ? <strong key={i}>{seg.text}</strong> : seg.text))}
          </p>
          <p className="rosetta-tab-specimen-links">
            <a className="rosetta-tab-link" href={HOME_REPLAY_PATH} onClick={openReplay}>{HOME_SPECIMEN_LINK}</a>
            <button type="button" className="rosetta-tab-link" onClick={() => setActiveTab('inquiry')}>{HOME_ASK_YOUR_OWN}</button>
          </p>
        </div>

        <h2 className="rosetta-tab-section-heading">What you can do here</h2>
        <FeatureCards cards={taskCards} />

        <WhoItsFor />

        <h2 className="rosetta-tab-section-heading rosetta-tab-more-heading">More</h2>
        <FeatureCards cards={moreCards} />
      </div>
    </div>
  );
}

function FeatureCards({ cards }: { cards: FeatureCard[] }) {
  return (
    <div className="rosetta-tab-cards">
      {cards.map(card => (
        <div key={card.id} className={`rosetta-tab-card${card.id === START_HERE_CARD_ID ? ' rosetta-tab-card-start' : ''}`}>
          {card.image && (
            <img src={card.image.src} alt={card.image.alt} className="rosetta-tab-card-image" />
          )}
          <div className="rosetta-tab-card-body">
            <h3>{card.heading}</h3>
            {card.id === START_HERE_CARD_ID && <span className="rosetta-tab-start-label">Start here</span>}
            <p>{card.body}</p>
            <button type="button" className="btn btn-secondary rosetta-tab-card-cta" onClick={card.onOpen}>
              {card.cta}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** t/1192: the how-it-works steps, an ordered list (the badge is decoration). Two steps until claim-to-source ships. */
function HowItWorks() {
  return (
    <section className="rosetta-tab-how" aria-labelledby="rosetta-tab-how-label">
      <p className="rosetta-tab-how-label" id="rosetta-tab-how-label">How it works</p>
      <ol className="rosetta-tab-steps">
        {HOME_HOW_IT_WORKS.slice(0, HOME_STEPS_SHOWN).map((step, i) => (
          <li key={step.title} className="rosetta-tab-step">
            <span className="rosetta-tab-step-badge" aria-hidden="true">{i + 1}</span>
            <strong className="rosetta-tab-step-title">{step.title}</strong>
            <span className="rosetta-tab-step-text">{step.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** t/1192: 'Who it's for', collapsed by default into one disclosure row (state not saved), after the task cards. */
function WhoItsFor() {
  const [open, setOpen] = useState(false);
  return (
    <section className="rosetta-tab-whofor">
      <button
        type="button"
        className="rosetta-tab-whofor-toggle"
        aria-expanded={open}
        aria-controls="rosetta-tab-whofor-body"
        onClick={() => setOpen(v => !v)}
      >
        <span className="rosetta-tab-whofor-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="rosetta-tab-whofor-label">Who it&rsquo;s for</span>
        <span className="rosetta-tab-whofor-summary">{WHO_FOR_SUMMARY}</span>
      </button>
      <div id="rosetta-tab-whofor-body" hidden={!open}>
            <p className="rosetta-tab-whofor-intro">
              <strong>AI Rosetta Stone tool</strong> is a multi-perspective research tool for AI policy/safety literature, built around a
              three-way debate engine (Accelerationist / Safetyist / Skeptic) plus a taxonomy editor over curated sources.
            </p>
            <div className="rosetta-tab-whofor-grid">
              <div className="rosetta-tab-whofor-item">
                <h3>Policy makers / congressional staff</h3>
                <p>Steelman a draft policy from three adversarial viewpoints before it&rsquo;s introduced, surfacing blind spots a single-perspective brief would miss.</p>
              </div>
              <div className="rosetta-tab-whofor-item">
                <h3>Journalists covering AI policy</h3>
                <p>Generate balanced framing for a story, with citeable sourced claims per perspective instead of one-sided quotes.</p>
              </div>
              <div className="rosetta-tab-whofor-item">
                <h3>Academic researchers (AI safety/governance)</h3>
                <p>
                  Trace claims across perspectives (accelerationist, safetyist, skeptic) back to source documents using the taxonomy.<br />
                  Download raw datasets directly for independent research and analysis.
                </p>
              </div>
              <div className="rosetta-tab-whofor-item">
                <h3>Think tank analysts</h3>
                <p>Stress-test a position paper by running it through the debate engine before publication.</p>
              </div>
              <div className="rosetta-tab-whofor-item">
                <h3>AI lab policy/trust &amp; safety teams</h3>
                <p>Pressure-test an internal governance proposal against external critique patterns before it reaches legal or comms.</p>
              </div>
              <div className="rosetta-tab-whofor-item">
                <h3>Educators / debate coaches</h3>
                <p>Teach structured argumentation using real literature-grounded positions rather than invented pro/con lists.</p>
              </div>
              <div className="rosetta-tab-whofor-item rosetta-tab-whofor-item-wide">
                <h3>Grant-makers / philanthropy program officers</h3>
                <p>Evaluate a funding thesis against the strongest counterarguments in the field.</p>
              </div>
            </div>

      </div>
    </section>
  );
}
