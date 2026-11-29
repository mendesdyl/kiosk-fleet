import { Cron } from "croner";
import { DateTime } from "luxon";

/**
 * Pure time math for schedules. Everything is computed in the schedule's IANA
 * timezone with Luxon, so DST transitions follow wall-clock time:
 * - a window "22:00–07:00" always ends at 07:00 local, however long the night;
 * - a time that does not exist (spring forward) moves forward by the gap;
 * - a time that happens twice (fall back) fires once.
 */

export interface WindowSpec {
  days: readonly number[]; // ISO weekday of the window START (1 = Mon … 7 = Sun)
  startTime: string; // "HH:MM"
  endTime: string; // "HH:MM"; <= start means it ends the next day
  timezone: string;
}

export interface TriggerSpec {
  days: readonly number[];
  times: readonly string[];
  cron: string | null;
  timezone: string;
}

export interface Interval {
  start: number;
  end: number;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseHHMM(s: string): { hour: number; minute: number } {
  const m = HHMM.exec(s.trim());
  if (!m) throw new Error(`Invalid time "${s}" (use HH:MM, 24h)`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export function isValidHHMM(s: string): boolean {
  return HHMM.test(s.trim());
}

export function isValidCron(expr: string, timezone = "UTC"): boolean {
  try {
    new Cron(expr, { timezone, paused: true });
    return true;
  } catch {
    return false;
  }
}

function at(day: DateTime, hhmm: string): DateTime {
  const { hour, minute } = parseHHMM(hhmm);
  return DateTime.fromObject(
    { year: day.year, month: day.month, day: day.day, hour, minute },
    { zone: day.zone },
  );
}

/** Windows that start on the given local calendar days (offsets relative to `now`'s day). */
function windowsAround(
  spec: WindowSpec,
  nowMs: number,
  fromDay: number,
  toDay: number,
): Interval[] {
  const today = DateTime.fromMillis(nowMs, { zone: spec.timezone }).startOf("day");
  const { hour: sh, minute: sm } = parseHHMM(spec.startTime);
  const { hour: eh, minute: em } = parseHHMM(spec.endTime);
  const overnight = eh * 60 + em <= sh * 60 + sm;
  const out: Interval[] = [];
  for (let i = fromDay; i <= toDay; i++) {
    const day = today.plus({ days: i });
    if (!spec.days.includes(day.weekday)) continue;
    const start = at(day, spec.startTime);
    const end = at(overnight ? day.plus({ days: 1 }) : day, spec.endTime);
    out.push({ start: start.toMillis(), end: end.toMillis() });
  }
  return out;
}

/** The window containing `nowMs`, if any. Adjacent/overlapping windows are merged. */
export function activeWindow(spec: WindowSpec, nowMs: number): Interval | null {
  const ws = windowsAround(spec, nowMs, -2, 2).sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const w of ws) {
    const last = merged.at(-1);
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else merged.push({ ...w });
  }
  return merged.find((m) => m.start <= nowMs && nowMs < m.end) ?? null;
}

/** The earliest window start or end strictly after `nowMs`, across all specs. */
export function nextBoundary(specs: readonly WindowSpec[], nowMs: number): number | null {
  let best: number | null = null;
  for (const spec of specs) {
    for (const w of windowsAround(spec, nowMs, -2, 8)) {
      for (const t of [w.start, w.end]) {
        if (t > nowMs && (best === null || t < best)) best = t;
      }
    }
  }
  return best;
}

export function nextWindowStart(spec: WindowSpec, nowMs: number): number | null {
  const starts = windowsAround(spec, nowMs, 0, 8)
    .map((w) => w.start)
    .filter((s) => s > nowMs);
  return starts.length ? Math.min(...starts) : null;
}

/** Union of active windows across several specs: in-window if any is active; end = latest end. */
export function combinedActiveWindow(specs: readonly WindowSpec[], nowMs: number): Interval | null {
  let out: Interval | null = null;
  for (const s of specs) {
    const w = activeWindow(s, nowMs);
    if (!w) continue;
    out = out ? { start: Math.min(out.start, w.start), end: Math.max(out.end, w.end) } : w;
  }
  return out;
}

/** All trigger instants in (fromExclusive, toInclusive]. */
export function triggersBetween(
  spec: TriggerSpec,
  fromExclusive: number,
  toInclusive: number,
): number[] {
  if (toInclusive <= fromExclusive) return [];
  if (spec.cron) {
    const cron = new Cron(spec.cron, { timezone: spec.timezone, paused: true });
    const out: number[] = [];
    let cursor: Date | null = new Date(fromExclusive);
    for (let i = 0; i < 10_000 && cursor; i++) {
      cursor = cron.nextRun(cursor);
      if (!cursor || cursor.getTime() > toInclusive) break;
      out.push(cursor.getTime());
    }
    return out;
  }
  const out = new Set<number>();
  const start = DateTime.fromMillis(fromExclusive, { zone: spec.timezone })
    .startOf("day")
    .minus({ days: 1 });
  const span = Math.ceil((toInclusive - fromExclusive) / 86_400_000) + 2;
  for (let i = 0; i <= span; i++) {
    const day = start.plus({ days: i });
    if (!spec.days.includes(day.weekday)) continue;
    for (const t of spec.times) {
      const ms = at(day, t).toMillis();
      if (ms > fromExclusive && ms <= toInclusive) out.add(ms);
    }
  }
  return [...out].sort((a, b) => a - b);
}

export function nextTrigger(spec: TriggerSpec, afterMs: number): number | null {
  if (spec.cron) {
    const next = new Cron(spec.cron, { timezone: spec.timezone, paused: true }).nextRun(
      new Date(afterMs),
    );
    return next ? next.getTime() : null;
  }
  const found = triggersBetween(spec, afterMs, afterMs + 8 * 86_400_000);
  return found[0] ?? null;
}

export function formatLocal(ms: number, timezone: string, fmt = "ccc HH:mm"): string {
  return DateTime.fromMillis(ms, { zone: timezone }).toFormat(fmt);
}
