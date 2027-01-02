// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4004 (Design t/3998, part 1): what Test my draft does, said before the author pastes anything. Placed in the New debate form.

import { useTopic } from '../../topic/TopicProvider';
import { useTopicSeats } from '../../topic/seats';
import { countWord } from './draftDebateModel';
import './DraftTestIntro.css';

export function DraftTestIntro() {
  const topic = useTopic();
  const seats = useTopicSeats();
  const count = countWord(seats.length);
  return (
    <div className="di-intro">
      <h3>Find the weak points in your draft before others do</h3>
      <p>{count.charAt(0).toUpperCase() + count.slice(1)} AI critics with different views read your draft, argue about it, and show you the sentences they object to and why.</p>
      <ul>
        {seats.map(seat => {
          const wants = topic.camps.find(c => c.key === seat.key)?.wants;
          // eslint-disable-next-line local/no-inline-style -- the camp's colour comes from the open topic
          return <li key={seat.key} style={{ borderLeftColor: seat.color }}><strong style={{ color: seat.color }}>{seat.label}</strong>{wants && <span>{wants}</span>}</li>;
        })}
      </ul>
      <p className="di-note">They are AI, not people. They can miss things and they can be wrong.</p>
    </div>
  );
}
