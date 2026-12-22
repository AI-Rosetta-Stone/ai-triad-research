// t/1491 (t/1487): reads one community debate by its configured id for Home's synthesis example and featured cards.
// A missing id, found:false, or a failed load returns null and records a WARN: the section hides, the page never errors.
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { buildSynthesisView, type SynthesisView } from '@lib/debate/synthesisView';
import type { CampSlice } from '@lib/debate/campSlice';

export interface HomeDebate {
  id: string;
  title: string;
  /** Transcript entries (turns). */
  turns: number;
  /** 'Dec 1, 2026', or '' when the session carries no date. */
  date: string;
  /** The concluding entry's synthesis as a view, or null when there is none. */
  synthesis: SynthesisView | null;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

export function formatHomeDate(iso: unknown): string {
  if (typeof iso !== 'string') return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function toHomeDebate(id: string, raw: unknown, camps?: CampSlice): HomeDebate | null {
  if (!isRec(raw) || raw.found === false) return null;
  const transcript = Array.isArray(raw.transcript) ? raw.transcript.filter(isRec) : [];
  const concluding = [...transcript].reverse().find(e => e.type === 'concluding' && isRec(e.metadata) && isRec((e.metadata as Rec).synthesis));
  const topic = isRec(raw.topic) ? str(raw.topic.final) ?? str(raw.topic.original) : str(raw.topic);
  const title = str(raw.title) ?? topic ?? '';
  if (!title) return null;
  let synthesis: SynthesisView | null = null;
  if (concluding) {
    synthesis = buildSynthesisView({
      synthesis: (concluding.metadata as Rec).synthesis,
      debaters: Array.isArray(raw.active_povers) ? raw.active_povers.filter((x): x is string => typeof x === 'string') : [],
      topic: title,
      transcriptIds: transcript.map(e => String(e.id ?? '')),
      camps,
    });
  }
  return { id, title, turns: transcript.length, date: formatHomeDate(raw.created_at ?? raw.updated_at), synthesis };
}

export async function loadHomeDebate(id: string, camps?: CampSlice): Promise<HomeDebate | null> {
  try {
    const debate = toHomeDebate(id, await api.loadCommunityDebateSession(id), camps);
    if (!debate) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'home', level: 'warn', message: `Home: community debate ${id} is missing or has no title; its section is hidden (WARN: fallback to hide)` });
    }
    return debate;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'home', level: 'warn',
      message: `Home: community debate ${id} did not load; its section is hidden (WARN: fallback to hide)`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return null;
  }
}
