// t/1189 follow-up (Design, t/1162 item 9): a perspective's short form (Acc / Saf / Skp) with its full name
// reachable without hovering. The full name is a hover title for mouse users and visually hidden text for
// screen readers. The short form stays in the accessible name too (t/1451, WCAG 2.5.3 label in name): a speech-input
// user who says 'click Skp' must hit it, and 'Skp' is not contained in 'Skeptic'.
import './PovShortLabel.css';

export function PovShortLabel({ short, full }: { short: string; full: string }) {
  return (
    <span className="pov-short-label" title={full}>
      <span>{short}</span>
      {/* The space is its own text node: a name computation trims a hidden span's leading space ('SkpSkeptic'). */}
      {' '}
      <span className="pov-short-label-full">{full}</span>
    </span>
  );
}
