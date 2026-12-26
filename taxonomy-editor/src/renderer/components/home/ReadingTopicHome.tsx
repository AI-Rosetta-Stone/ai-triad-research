// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2789 (docs/ux/pilot-topic-reading-only.md section 2, Design t/2588): the front page of a topic that offers reading only. Everything on it comes from the topic's own
// name, summary, camps and pack copy; nothing names an AI camp. Not shown, by the spec: the debate hero, community debates, "Chat with this camp", any edit or share control.
// Not built: "Start with" (the topic has no starting points to read yet; the spec omits the section when there are none) and the "Switch topic" link (there is no switcher to link to).

import { useState, type FormEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useTopic } from '../../topic/TopicProvider';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { campFiles } from '../../hooks/useTaxonomyStore/campFiles';
import { goToPath } from '../../navigation/restore';
import { defaultCampPrefix } from '../../navigation/campTabs';
import { pageAddress } from '../../lib/siteAddress';
import { campColorRef } from '../../topic/campColors';
import type { PovTaxonomyFile } from '../../types/taxonomy';
import { TopicStanding } from '../topicHome/TopicStanding';
import { DocumentsMissingNote } from './DocumentsMissingNote';
import './ReadingTopicHome.css';

const DEFAULT_STEPS = [
  { title: 'Pick a perspective', text: 'Each one reads the topic from its own point of view.' },
  { title: 'Open an item', text: 'Every item is a belief, a desire or an intention of that perspective.' },
  { title: 'Follow its sources', text: 'An item shows the passages and documents behind it.' },
] as const;

/** The not-offered tools, in words, for the closing line. Reading is always offered, so only these can be missing. */
const NOT_OFFERED_IN_WORDS = 'Debates, chat and op-eds';

const countOf = (file: PovTaxonomyFile | null, category: string): number =>
  file ? file.nodes.filter((n) => String(n.category).toLowerCase() === category).length : 0;

/** `1 belief`, `2 beliefs`: the spec's line is `N beliefs · N desires · N intentions`, read with the singular where N is 1. */
const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function ReadingTopicHome() {
  const topic = useTopic();
  const files = useTaxonomyStore(useShallow((s) => campFiles(s, topic).map((c) => c.file)));
  const [query, setQuery] = useState('');
  const steps = topic.intro.steps?.length ? topic.intro.steps : DEFAULT_STEPS;

  const search = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    const store = useTaxonomyStore.getState();
    store.setFindQuery(q);
    goToPath(topic, `/taxonomy/${defaultCampPrefix(topic)}`);
    store.setToolbarPanel('search');
  };

  return (
    <div className="rosetta-tab rth">
      <main className="rosetta-tab-inner home-main rth-main">
        <header className="rth-head">
          <p className="rth-eyebrow">Topic</p>
          <h1 className="rth-title">{topic.name}</h1>
          <p className="rth-summary">{topic.summary}</p>
        </header>
        <DocumentsMissingNote />
        <TopicStanding titled={false} />

        <section className="rth-card" aria-labelledby="rth-search-label">
          <h2 className="rth-label" id="rth-search-label">Search this topic</h2>
          <form className="rth-search" onSubmit={search} role="search">
            <input className="rth-input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-labelledby="rth-search-label" />
            <button className="btn btn-primary rth-button" type="submit">Search</button>
          </form>
          <p className="rth-muted">Finds items in the {topic.name} taxonomy. Open one to see the sources behind it.</p>
        </section>

        <section aria-labelledby="rth-browse-label">
          <h2 className="rth-label" id="rth-browse-label">Browse by perspective</h2>
          {topic.camps.length === 0 ? (
            <p className="rth-muted">This topic has no content yet.</p>
          ) : (
            <ul className="rth-camps">
              {topic.camps.map((camp, i) => {
                const file = files[i] ?? null;
                const path = `/taxonomy/${camp.prefix}`;
                return (
                  <li key={camp.key} className="rth-camp" style={{ borderLeftColor: campColorRef(camp.prefix) }}>
                    <span className="rth-camp-name" style={{ color: campColorRef(camp.prefix) }}>{camp.label}</span>
                    <span className="rth-muted rth-camp-counts">
                      {file ? `${counted(countOf(file, 'beliefs'), 'belief', 'beliefs')} · ${counted(countOf(file, 'desires'), 'desire', 'desires')} · ${counted(countOf(file, 'intentions'), 'intention', 'intentions')}` : ' '}
                    </span>
                    <a className="rth-link" href={pageAddress(path)} aria-label={`Browse ${camp.label}`} onClick={(e) => {
                      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
                      e.preventDefault();
                      goToPath(topic, path);
                    }}>Browse</a>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="rth-how-label">
          <h2 className="rth-label" id="rth-how-label">How to read an item</h2>
          <ol className="rth-steps">
            {steps.map((step, i) => (
              <li key={step.title} className="rth-step">
                <strong>{i + 1}. {step.title}</strong>
                <span className="rth-muted">{step.text}</span>
              </li>
            ))}
          </ol>
        </section>

        <footer className="rth-close">
          <p className="rth-muted">In this topic you can browse the taxonomy, open an item with its sources, and search. {NOT_OFFERED_IN_WORDS} are not available here.</p>
        </footer>
      </main>
    </div>
  );
}
