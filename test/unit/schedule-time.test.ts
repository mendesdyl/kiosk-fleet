import { describe, expect, it } from "vitest";
import {
  activeWindow,
  combinedActiveWindow,
  isValidCron,
  nextBoundary,
  nextTrigger,
  nextWindowStart,
  triggersBetween,
} from "../../src/core/schedule-time.js";

const ALL = [1, 2, 3, 4, 5, 6, 7];
const night = { days: ALL, startTime: "22:00", endTime: "07:00", timezone: "Europe/Paris" };
const t = (iso: string) => Date.parse(iso);

describe("blackout windows", () => {
  it("detects a same-day window", () => {
    const w = { days: ALL, startTime: "09:00", endTime: "17:00", timezone: "UTC" };
    expect(activeWindow(w, t("2026-06-15T12:00:00Z"))).toEqual({
      start: t("2026-06-15T09:00:00Z"),
      end: t("2026-06-15T17:00:00Z"),
    });
    expect(activeWindow(w, t("2026-06-15T17:00:00Z"))).toBeNull(); // end is exclusive
    expect(activeWindow(w, t("2026-06-15T08:59:59Z"))).toBeNull();
  });

  it("handles overnight windows in the schedule's timezone", () => {
    // 23:30 Paris (CEST, UTC+2) on 15 June
    const w = activeWindow(night, t("2026-06-15T21:30:00Z"));
    expect(w).toEqual({ start: t("2026-06-15T20:00:00Z"), end: t("2026-06-16T05:00:00Z") });
    // 06:59 Paris next morning still inside
    expect(activeWindow(night, t("2026-06-16T04:59:00Z"))?.end).toBe(t("2026-06-16T05:00:00Z"));
    expect(activeWindow(night, t("2026-06-16T05:00:00Z"))).toBeNull();
  });

  it("uses the start day for day-of-week filtering", () => {
    const fridayNight = { ...night, days: [5] }; // Friday 22:00 → Saturday 07:00
    // Saturday 03:00 Paris (2026-06-20 is a Saturday)
    expect(activeWindow(fridayNight, t("2026-06-20T01:00:00Z"))).not.toBeNull();
    // Saturday 23:00 Paris: Saturday is not selected
    expect(activeWindow(fridayNight, t("2026-06-20T21:00:00Z"))).toBeNull();
  });

  it("ends at 07:00 wall-clock across spring-forward (8h night)", () => {
    // 00:00 CET on 2026-03-29, clocks jump 02:00 → 03:00
    const w = activeWindow(night, t("2026-03-28T23:00:00Z"));
    expect(w?.start).toBe(t("2026-03-28T21:00:00Z")); // 22:00 CET
    expect(w?.end).toBe(t("2026-03-29T05:00:00Z")); // 07:00 CEST
  });

  it("ends at 07:00 wall-clock across fall-back (10h night)", () => {
    // 01:00 CEST on 2026-10-25, clocks go 03:00 → 02:00
    const w = activeWindow(night, t("2026-10-24T23:00:00Z"));
    expect(w?.start).toBe(t("2026-10-24T20:00:00Z")); // 22:00 CEST
    expect(w?.end).toBe(t("2026-10-25T06:00:00Z")); // 07:00 CET
  });

  it("moves a start time that does not exist (spring-forward gap) forward", () => {
    const gap = { days: ALL, startTime: "02:30", endTime: "04:00", timezone: "Europe/Paris" };
    const w = activeWindow(gap, t("2026-03-29T01:45:00Z")); // 03:45 CEST
    expect(w).not.toBeNull();
    expect(w?.start).toBe(t("2026-03-29T01:30:00Z")); // 03:30 CEST
    expect(w?.end).toBe(t("2026-03-29T02:00:00Z")); // 04:00 CEST
  });

  it("finds the next boundary and the next start", () => {
    const noon = t("2026-06-15T10:00:00Z");
    expect(nextBoundary([night], noon)).toBe(t("2026-06-15T20:00:00Z"));
    expect(nextBoundary([night], t("2026-06-15T23:00:00Z"))).toBe(t("2026-06-16T05:00:00Z"));
    expect(nextWindowStart(night, noon)).toBe(t("2026-06-15T20:00:00Z"));
    const early = { days: ALL, startTime: "05:00", endTime: "06:00", timezone: "Europe/Paris" };
    expect(nextBoundary([night, early], t("2026-06-15T23:00:00Z"))).toBe(t("2026-06-16T03:00:00Z"));
  });

  it("combines several windows", () => {
    const evening = { days: ALL, startTime: "18:00", endTime: "23:00", timezone: "Europe/Paris" };
    const w = combinedActiveWindow([evening, night], t("2026-06-15T20:30:00Z"));
    expect(w?.end).toBe(t("2026-06-16T05:00:00Z"));
  });
});

describe("trigger schedules", () => {
  it("lists occurrences in a range, respecting days", () => {
    const weekdays = {
      days: [1, 2, 3, 4, 5],
      times: ["06:55", "18:00"],
      cron: null,
      timezone: "Europe/Paris",
    };
    // Fri 2026-06-19 00:00Z → Mon 2026-06-22 23:59Z
    const got = triggersBetween(weekdays, t("2026-06-19T00:00:00Z"), t("2026-06-22T23:59:00Z"));
    expect(got).toEqual([
      t("2026-06-19T04:55:00Z"),
      t("2026-06-19T16:00:00Z"),
      t("2026-06-22T04:55:00Z"),
      t("2026-06-22T16:00:00Z"),
    ]);
  });

  it("fires once on a fall-back day for a repeated local time", () => {
    const spec = { days: ALL, times: ["01:30"], cron: null, timezone: "America/New_York" };
    // whole local day of 2026-11-01 (EDT→EST at 02:00)
    const got = triggersBetween(spec, t("2026-11-01T04:00:00Z"), t("2026-11-02T04:59:00Z"));
    expect(got).toHaveLength(1);
  });

  it("fires once on a spring-forward day for a skipped local time", () => {
    const spec = { days: ALL, times: ["02:30"], cron: null, timezone: "America/New_York" };
    const got = triggersBetween(spec, t("2026-03-08T05:00:00Z"), t("2026-03-09T03:59:00Z"));
    expect(got).toEqual([t("2026-03-08T07:30:00Z")]); // 03:30 EDT
  });

  it("supports cron expressions with timezones", () => {
    const spec = { days: ALL, times: [], cron: "55 6 * * *", timezone: "Europe/Paris" };
    expect(nextTrigger(spec, t("2026-03-29T00:00:00Z"))).toBe(t("2026-03-29T04:55:00Z")); // CEST
    expect(nextTrigger(spec, t("2026-03-27T12:00:00Z"))).toBe(t("2026-03-28T05:55:00Z")); // CET
    expect(isValidCron("not a cron")).toBe(false);
    expect(
      triggersBetween(spec, t("2026-06-01T00:00:00Z"), t("2026-06-03T00:00:00Z")),
    ).toHaveLength(2);
  });

  it("returns the next run for times-based triggers", () => {
    const spec = { days: ALL, times: ["06:55"], cron: null, timezone: "Europe/Paris" };
    expect(nextTrigger(spec, t("2026-06-15T05:00:00Z"))).toBe(t("2026-06-16T04:55:00Z"));
  });
});
