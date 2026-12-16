import { describe, expect, it } from "vitest";
import { deliveryWindows, findWindow, formatSlot, markFull, slotsSettingsSchema, zonedTime } from "./slots";

const rules = (fields: Record<string, unknown> = {}) =>
  slotsSettingsSchema.parse({ enabled: true, timezone: "America/New_York", opens: "10:00", closes: "13:00", windowMinutes: 60, daysAhead: 1, leadMinutes: 60, ...fields });

describe("zonedTime", () => {
  it("finds the instant of a wall-clock time, across daylight saving", () => {
    expect(new Date(zonedTime(2026, 12, 16, 18 * 60, "America/New_York")).toISOString()).toBe("2026-12-16T23:00:00.000Z");
    expect(new Date(zonedTime(2026, 7, 1, 18 * 60, "America/New_York")).toISOString()).toBe("2026-07-01T22:00:00.000Z");
    expect(new Date(zonedTime(2026, 7, 1, 9 * 60, "Asia/Kolkata")).toISOString()).toBe("2026-07-01T03:30:00.000Z");
  });
});

describe("deliveryWindows", () => {
  it("lists today's remaining windows after the lead time, then tomorrow's", () => {
    // 10:30 in New York: 10–11 and 11–12 are too soon (an hour's notice), 12–1 is left.
    const now = new Date("2026-12-16T15:30:00Z");
    const windows = deliveryWindows(rules(), now);
    expect(windows.map((window) => [window.day, window.start])).toEqual([
      ["2026-12-16", "2026-12-16T17:00:00.000Z"],
      ["2026-12-17", "2026-12-17T15:00:00.000Z"],
      ["2026-12-17", "2026-12-17T16:00:00.000Z"],
      ["2026-12-17", "2026-12-17T17:00:00.000Z"],
    ]);
    expect(windows[0].end).toBe("2026-12-16T18:00:00.000Z");
  });

  it("skips closed days, shortens the last window and is empty when off", () => {
    const now = new Date("2026-12-16T05:00:00Z"); // a Wednesday, before opening
    const wednesdayOff = deliveryWindows(rules({ days: [4], windowMinutes: 120 }), now);
    expect(wednesdayOff.every((window) => window.day === "2026-12-17")).toBe(true);
    expect(wednesdayOff.at(-1)).toMatchObject({ start: "2026-12-17T17:00:00.000Z", end: "2026-12-17T18:00:00.000Z" });
    expect(deliveryWindows(rules({ enabled: false }), now)).toEqual([]);
  });

  it("only accepts windows that are still on offer", () => {
    const now = new Date("2026-12-16T15:30:00Z");
    expect(findWindow(rules(), now, "2026-12-16T17:00:00+00:00")).not.toBeNull();
    expect(findWindow(rules(), now, "2026-12-16T15:00:00.000Z")).toBeNull();
    expect(findWindow(rules(), now, "2026-12-16T17:30:00.000Z")).toBeNull();
    expect(findWindow(rules(), now, "soon")).toBeNull();
  });

  it("marks windows that reached the limit", () => {
    const windows = deliveryWindows(rules(), new Date("2026-12-16T15:30:00Z"));
    const marked = markFull(windows, { "2026-12-16T17:00:00.000Z": 3 }, 3);
    expect(marked[0].full).toBe(true);
    expect(marked[1].full).toBe(false);
    expect(markFull(windows, {}, null)[0].full).toBeUndefined();
  });
});

describe("slot settings", () => {
  it("refuses impossible hours and zones", () => {
    expect(slotsSettingsSchema.safeParse({ opens: "22:00", closes: "10:00" }).success).toBe(false);
    expect(slotsSettingsSchema.safeParse({ timezone: "Mars/Olympus" }).success).toBe(false);
    expect(slotsSettingsSchema.safeParse({ windowMinutes: 45 }).success).toBe(false);
    expect(slotsSettingsSchema.parse({}).enabled).toBe(false);
  });
});

describe("formatSlot", () => {
  it("shows the window in the store's zone", () => {
    const text = formatSlot({ start: "2026-12-16T23:00:00.000Z", end: "2026-12-17T00:00:00.000Z" }, "America/New_York", "en");
    expect(text).toMatch(/Wed, Dec 16 · 6:00\s?–\s?7:00\sPM/);
  });
});
