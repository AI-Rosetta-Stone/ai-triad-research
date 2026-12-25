// t/1491 (t/1487 D, spec §1): the status strip. It replaces the stacked guest, free-tier and update notices on Home:
// product name, the nav, and (web, no principal) a guest chip and a sign-in menu. The update chip portals into the slot.
import { useEffect, useRef, useState } from 'react';
import { INTRO_TITLE } from '@lib/electron-shared/introCopy';
import { goToPath } from '../../navigation/restore';
import { defaultCampPrefix } from '../../navigation/campTabs';
import { useTopic } from '../../topic/TopicProvider';
import { useIntroCopy } from '../../topic/useIntroCopy';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { HOME_PERSPECTIVES_ID, HOME_UPDATE_SLOT_ID } from './homeSlots';
import './HomeStatusStrip.css';
import { pageAddress } from '../../lib/siteAddress';

const isWeb = () => import.meta.env.VITE_TARGET === 'web';

const NAV: readonly { label: string; path: string }[] = [
  { label: 'Chat', path: '/chat' },
  { label: 'Op-Eds', path: '/opeds' },
  { label: 'Taxonomy', path: '/taxonomy' }, // t/2713: completed with the topic's first camp where it renders
];

const PROVIDERS: readonly { label: string; id: string }[] = [
  { label: 'GitHub', id: 'github' },
  { label: 'Google', id: 'google' },
  { label: 'Microsoft', id: 'aad' },
];

function SignInMenu() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusFirst = useRef(false);
  const items = () => Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  // t/1492: ArrowDown on the button opens the menu and moves into it; arrows then cycle the items (role=menu contract).
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const list = items();
    if (!open) { if (e.key === 'ArrowDown') { e.preventDefault(); focusFirst.current = true; setOpen(true); } return; }
    e.preventDefault();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const step = e.key === 'ArrowDown' ? 1 : -1;
    list[(at + step + list.length) % list.length]?.focus();
  };
  useEffect(() => { if (open && focusFirst.current) { focusFirst.current = false; items()[0]?.focus(); } }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); trigger.current?.focus(); } }; // focus returns to the button the menu opened from
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return (
    <div className="home-strip-signin" ref={wrap} onKeyDown={onKeyDown}>
      <button ref={trigger} type="button" className="home-btn-primary home-strip-signin-btn" aria-haspopup="menu" aria-expanded={open} aria-label="Sign in to keep your work" onClick={() => setOpen(v => !v)}>
        <span className="home-strip-signin-long">Sign in to keep your work</span>
        <span className="home-strip-signin-short" aria-hidden="true">Sign in</span>
      </button>
      {open && (
        <div className="home-strip-menu" role="menu">
          {PROVIDERS.map(p => (
            <a key={p.id} role="menuitem" className="home-strip-menu-item" href={pageAddress(`/api/auth/fresh-login/${p.id}`)}>{p.label}</a>
          ))}
          <a role="menuitem" className="home-strip-menu-item home-strip-menu-trouble" href={pageAddress('/api/auth/logout')}>Trouble signing in? Clear session and retry</a>
        </div>
      )}
    </div>
  );
}

export function HomeStatusStrip({ onDebate }: { onDebate: () => void }) {
  const topic = useTopic();
  const hasVoices = !!useIntroCopy().fields.voices; // t/3130: no voices, no Perspectives block to scroll to
  const auth = useAuthStatus();
  const guest = isWeb() && auth?.anonymous === true; // no principal: a guest. Desktop has no anonymous mode.
  return (
    <header className="home-strip">
      <span className="home-strip-name">{INTRO_TITLE}</span>
      <nav className="home-strip-nav" aria-label="Home sections">
        <button type="button" className="home-strip-link" onClick={onDebate}>Debate</button>
        {hasVoices && <button type="button" className="home-strip-link" onClick={() => document.getElementById(HOME_PERSPECTIVES_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Perspectives</button>}
        {NAV.map(n => {
          const path = n.path === '/taxonomy' ? `/taxonomy/${defaultCampPrefix(topic)}` : n.path;
          return (
            <a key={n.label} className="home-strip-link" href={pageAddress(path)} onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              goToPath(topic, path);
            }}>{n.label}</a>
          );
        })}
      </nav>
      <span className="home-strip-right">
        <span id={HOME_UPDATE_SLOT_ID} />
        {guest && <span className="home-strip-chip">Guest · nothing is saved</span>}
        {guest && <SignInMenu />}
      </span>
    </header>
  );
}
