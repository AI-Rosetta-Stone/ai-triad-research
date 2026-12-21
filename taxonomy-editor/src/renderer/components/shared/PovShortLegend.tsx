// t/1189 follow-up (Design, t/1162 item 9): the visible first mention of the perspective short forms.
// One muted line, shown once above the first chip group on a screen that uses Acc / Saf / Skp.
import { useTopic } from '../../topic/TopicProvider';
import './PovShortLegend.css';

export function PovShortLegend() {
  const topic = useTopic();
  return (
    <p className="pov-short-legend">{topic.camps.map(c => `${c.shortLabel} ${c.label}`).join(', ')}</p>
  );
}
