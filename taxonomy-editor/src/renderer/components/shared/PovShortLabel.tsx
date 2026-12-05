// t/1189 follow-up (Design, t/1162 item 9): a perspective's short form (Acc / Saf / Skp) with its full name
// reachable without hovering. The full name is a hover title for mouse users and visually hidden text for
// screen readers; the short form itself is hidden from them so it isn't read as a stray word.
import './PovShortLabel.css';

export function PovShortLabel({ short, full }: { short: string; full: string }) {
  return (
    <span className="pov-short-label" title={full}>
      <span aria-hidden="true">{short}</span>
      <span className="pov-short-label-full">{full}</span>
    </span>
  );
}
