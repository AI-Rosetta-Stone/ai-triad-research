// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1491 (t/1487 D): the home page, rebuilt to the PI's spec (C:/tmp/d/home-redesign-issue.md, HLD §2): Debate is the front
// door. A status strip, the hero (start a debate), Meet the perspectives, a real debate's synthesis, More ways to work,
// personas, featured debates, and a footer. It replaces the t/4543 feature-card page; the card thumbnails, the Ask a Question,
// Settings and Survey cards and the random-example link (useHomeReplay) are gone from Home. Ask a Question keeps its own route.

import { useRef } from 'react';
import { TopicSetupHome } from './topicSetup/TopicSetupHome';
import { HomeStatusStrip } from './home/HomeStatusStrip';
import { HomeHero } from './home/HomeHero';
import { HomePerspectives, HomeSynthesis, HomeMoreWays, HomePersonas, HomeFeatured, HomeFooter } from './home/HomeSections';
import { TopicStanding } from './topicHome/TopicStanding';
import { ReadingTopicHome } from './home/ReadingTopicHome';
import { HomeLoading } from './home/HomeLoading';
import { offersOnlyReading, useOfferedTools } from '../hooks/useOfferedTools';
import './RosettaStoneTab.css';

export function RosettaStoneTab() {
  return <TopicSetupHome><HomePage /></TopicSetupHome>;
}

function HomePage() {
  const topicRef = useRef<HTMLTextAreaElement>(null);
  const { tools, ready } = useOfferedTools(); // t/2789: what the topic offers decides which front page it gets
  // 'Debate' in the strip and the persona call-to-action both scroll to the debate box and focus it.
  const toDebateBox = () => {
    const el = topicRef.current;
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.focus({ preventScroll: true });
  };
  if (!ready) return <HomeLoading />; // a topic's page does not know what it offers until the config answers: no AI Home flash
  if (offersOnlyReading(tools)) return <ReadingTopicHome />;
  return (
    <div className="rosetta-tab">
      <HomeStatusStrip onDebate={toDebateBox} />
      <main className="rosetta-tab-inner home-main">
        <TopicStanding />
        <HomeHero ref={topicRef} />
        <HomePerspectives />
        <HomeSynthesis />
        <HomeMoreWays />
        <HomePersonas onDebate={toDebateBox} />
        <HomeFeatured />
        <HomeFooter />
      </main>
    </div>
  );
}
