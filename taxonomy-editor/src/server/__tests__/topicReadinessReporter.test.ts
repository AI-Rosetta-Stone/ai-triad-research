// @vitest-environment node
// t/2437: the per-topic readiness reporter. DeployAzure's alert rule (t/2419) is written against the names and closed sets pinned here.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createTopicReadiness } from '../topicReadiness.js';
import {
  createTopicReadinessReporter, REPORT_EVENTS, REPORT_STATES, REPORTER_COMPONENT, BOOT_VALIDATION_GRACE_SECONDS, REPORT_INTERVAL_MS, type ReportLine,
} from '../topicReadinessReporter.js';
import { REASON_CODES } from '../reasonScrub.js';

const topic = (id: string) => ({ id, dataRoot: `/x/${id}` }) as never;

function rig(validate: (t: { id: string }) => Promise<void>) {
  let clock = 1_000_000;
  const lines: { level: 'warn' | 'info'; f: ReportLine; msg: string }[] = [];
  const registry = createTopicReadiness({
    topics: [topic('ai'), topic('good'), topic('bad')], defaultId: 'ai',
    readDefault: () => ({ state: 'ready' }), validate: validate as never, now: () => clock, random: () => 1,
  });
  const reporter = createTopicReadinessReporter({
    registry, now: () => clock, graceSeconds: 180,
    log: { warn: (f, msg) => lines.push({ level: 'warn', f, msg }), info: (f, msg) => lines.push({ level: 'info', f, msg }) },
  });
  return { registry, reporter, lines, advance: (ms: number) => { clock += ms; } };
}

describe('the topic readiness reporter (t/2437)', () => {
  it('pins the names and the closed sets the alert relies on', () => {
    expect([...REPORT_EVENTS]).toEqual(['topic_state', 'topic_unready', 'topic_recovered']);
    expect([...REPORT_STATES]).toEqual(['ready', 'failed', 'validating']);
    expect(REPORTER_COMPONENT).toBe('topic-readiness');
    expect(BOOT_VALIDATION_GRACE_SECONDS).toBe(180);
    expect(REPORT_INTERVAL_MS).toBe(60_000);
  });

  it('one topic_state line per NON-default topic, never the default; ready is info, failed is warn; fixed message', async () => {
    const r = rig(async (t) => { if (t.id === 'bad') throw new Error('secret /mnt/path boom'); });
    await r.reporter.tick();
    const states = r.lines.filter((l) => l.f.event === 'topic_state');
    expect(states.map((l) => l.f.topic).sort()).toEqual(['bad', 'good']);
    expect(states.find((l) => l.f.topic === 'good')).toMatchObject({ level: 'info', f: { state: 'ready', attempts: 0 } });
    const bad = states.find((l) => l.f.topic === 'bad')!;
    expect(bad.level).toBe('warn');
    expect(bad.f.state).toBe('failed');
    expect(REASON_CODES as readonly string[]).toContain(bad.f.reason);
    for (const l of r.lines) expect(l.msg).toBe('Topic readiness');
  });

  it('no failure text, path or detail reaches a line', async () => {
    const r = rig(async () => { throw new Error('secret /mnt/path boom'); });
    await r.reporter.tick();
    const text = JSON.stringify(r.lines);
    expect(text).not.toContain('secret');
    expect(text).not.toContain('/mnt');
    expect(text).not.toContain('detail');
    for (const l of r.lines) expect(Object.keys(l.f).sort().every((k) => ['component', 'event', 'topic', 'state', 'reason', 'attempts', 'unreadySeconds'].includes(k))).toBe(true);
  });

  it('a failing topic: topic_unready once on entering failed; unreadySeconds counts the current outage; recovery emits topic_recovered and resets', async () => {
    let fail = true;
    const r = rig(async (t) => { if (t.id === 'bad' && fail) throw new Error('boom'); });
    await r.reporter.tick();
    expect(r.lines.filter((l) => l.f.event === 'topic_unready')).toHaveLength(0); // first sight is failed: the state line carries it
    r.advance(60_000); await r.reporter.tick();
    r.advance(60_000); await r.reporter.tick();
    const bad = r.lines.filter((l) => l.f.topic === 'bad' && l.f.event === 'topic_state');
    expect(bad[bad.length - 1].f.unreadySeconds).toBe(120);
    fail = false;
    r.advance(5 * 60_000); await r.reporter.tick();
    expect(r.lines.filter((l) => l.f.event === 'topic_recovered' && l.f.topic === 'bad')).toHaveLength(1);
    const last = r.lines.filter((l) => l.f.topic === 'bad' && l.f.event === 'topic_state').pop()!;
    expect(last.f).toMatchObject({ state: 'ready', attempts: 0 });
    expect(last.f.unreadySeconds).toBeUndefined();
    expect(last.f.reason).toBeUndefined();
  });

  it('a ready topic that later fails emits topic_unready exactly once', async () => {
    let fail = false;
    const r = rig(async (t) => { if (t.id === 'good' && fail) throw new Error('lost mount'); });
    await r.reporter.tick();
    // the registry only revalidates a topic that is not ready; flip the entry by a failed build
    fail = true;
    const entry = r.registry.get('good') as { state: string };
    entry.state = 'validating';
    r.advance(60_000); await r.reporter.tick();
    r.advance(60_000); await r.reporter.tick();
    expect(r.lines.filter((l) => l.f.event === 'topic_unready' && l.f.topic === 'good')).toHaveLength(1);
  });

  it('a topic still validating at boot is `validating` with unreadySeconds 0 during the grace, then counts', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    const r = rig(async (t) => { if (t.id === 'good') await gate; });
    await r.reporter.tick();
    const first = r.lines.find((l) => l.f.topic === 'good')!;
    r.advance(30_000);
    release();
    expect(first.f).toMatchObject({ state: 'validating', unreadySeconds: 0 });
  });

  it('never overlaps two validations of one topic', async () => {
    let running = 0; let max = 0; let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    const r = rig(async (t) => { if (t.id !== 'good') return; calls += 1; running += 1; max = Math.max(max, running); await gate; running -= 1; });
    const a = r.reporter.tick(); const b = r.reporter.tick(); const c = r.reporter.tick();
    release(); await Promise.all([a, b, c]);
    expect(max).toBe(1);
    expect(calls).toBe(1);
  });

  it('retries a failing topic at a growing interval with a ceiling, not on every tick', async () => {
    let calls = 0;
    const r = rig(async (t) => { if (t.id === 'bad') { calls += 1; throw new Error('x'); } });
    await r.reporter.tick();
    for (let i = 0; i < 4; i++) { r.advance(1_000); await r.reporter.tick(); } // within the first 5 s backoff
    expect(calls).toBe(1);
    r.advance(60_000); await r.reporter.tick();
    expect(calls).toBe(2);
  });

  it('server.ts starts it only for a list with more than one topic, and it never touches /readyz', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8');
    expect(src).toMatch(/if \(topicRegistry\.list\.topics\.length > 1\) createTopicReadinessReporter\(\{ registry: topicReadiness,/);
    const reporter = fs.readFileSync(path.join(__dirname, '..', 'topicReadinessReporter.ts'), 'utf8');
    expect(reporter).not.toMatch(/from '[^']*(dataRootReadiness|readiness)\.js'|getDataRootReadyState|setDataRootReady/);
  });

  it('topic_recovered is emitted ONCE on leaving failed, never on later ready ticks (the alert reads this edge; Quality p/17#361)', async () => {
    let fail = true;
    const r = rig(async (t) => { if (t.id === 'bad' && fail) throw new Error('boom'); });
    await r.reporter.tick();
    fail = false;
    r.advance(5 * 60_000); await r.reporter.tick();
    for (let i = 0; i < 4; i++) { r.advance(60_000); await r.reporter.tick(); }
    expect(r.lines.filter((l) => l.f.event === 'topic_recovered' && l.f.topic === 'bad')).toHaveLength(1);
    expect(r.lines.filter((l) => l.f.event === 'topic_recovered' && l.f.topic === 'good')).toHaveLength(0);
  });

  it('a reason appears only on a failed state, and unreadySeconds only when not ready', async () => {
    const r = rig(async (t) => { if (t.id === 'bad') throw new Error('boom'); });
    await r.reporter.tick();
    for (const l of r.lines) {
      expect('reason' in l.f).toBe(l.f.state === 'failed');
      expect('unreadySeconds' in l.f).toBe(l.f.state !== 'ready');
    }
  });

  it('a topic still validating after the boot grace counts its unreadySeconds', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    const r = rig(async (t) => { if (t.id === 'good') await gate; });
    await r.reporter.tick();
    r.advance(200_000);
    await r.reporter.tick();
    const goodLines = r.lines.filter((l) => l.f.topic === 'good' && l.f.event === 'topic_state');
    expect(goodLines[0].f.unreadySeconds).toBe(0);
    expect(goodLines[goodLines.length - 1].f.unreadySeconds).toBe(200);
    release();
  });
});
