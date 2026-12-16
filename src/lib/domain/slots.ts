import { z } from "zod";

/**
 * ===========================================================================
 *  DELIVERY TIME SLOTS
 * ===========================================================================
 *
 *  Shoppers choose "as soon as possible" or a time window ("6:00–7:00 PM")
 *  today or in the next few days. Windows follow the store's opening hours
 *  in the store's own time zone, whatever zone the server runs in.
 *
 *  A window is identified by its start instant (ISO, UTC). The server
 *  rebuilds the list when an order comes in, so a shopper can only ever pick
 *  a window that exists; the database counts orders per window and refuses
 *  one more than the limit (see the delivery_slots migration).
 */

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const WINDOW_LENGTHS = [30, 60, 90, 120, 180, 240] as const;
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6] as const;

export function isTimeZone(value: string): boolean {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export const slotsSettingsSchema = z
  .object({
    /** Offer time windows at checkout. */
    enabled: z.boolean().default(false),
    /** Keep "As soon as possible" as a choice next to the windows. */
    asap: z.boolean().default(true),
    /** IANA time zone the hours below are in, e.g. America/New_York. */
    timezone: z.string().trim().max(60).refine(isTimeZone, "Choose a time zone").default("UTC"),
    /** Days of the week with windows: 0 = Sunday … 6 = Saturday. */
    days: z
      .array(z.number().int().min(0).max(6))
      .max(7)
      .transform((days) => [...new Set(days)].sort())
      .default([...ALL_DAYS]),
    opens: z.string().regex(TIME, "Use a time like 10:00").default("10:00"),
    closes: z.string().regex(TIME, "Use a time like 22:00").default("22:00"),
    windowMinutes: z.coerce
      .number()
      .int()
      .refine((value) => (WINDOW_LENGTHS as readonly number[]).includes(value), "Choose a window length")
      .default(60),
    /** Most orders in one window. `null` = no limit. */
    capacity: z.coerce.number().int("Enter a whole number").min(1, "At least 1").max(1000).nullable().default(null),
    /** How many days after today can be chosen (0 = today only). */
    daysAhead: z.coerce.number().int().min(0).max(13).default(2),
    /** A window must start at least this long after the order. */
    leadMinutes: z.coerce.number().int().min(0).max(1440).default(60),
  })
  .refine((slots) => minutesOf(slots.closes) > minutesOf(slots.opens), {
    message: "Closing time must be after opening time",
    path: ["closes"],
  })
  .prefault({});

export type SlotsSettings = z.infer<typeof slotsSettingsSchema>;

/** A chosen or offered window, as instants. */
export type DeliverySlot = { start: string; end: string };

/** A window offered at checkout. `day` is the store's local date, yyyy-mm-dd. */
export type SlotWindow = DeliverySlot & { day: string; full?: boolean };

/* ------------------------------------------------------------ time zones */

type Parts = { year: number; month: number; day: number; hour: number; minute: number };

const partFormats = new Map<string, Intl.DateTimeFormat>();

function zonedParts(ms: number, timeZone: string): Parts {
  let format = partFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    partFormats.set(timeZone, format);
  }
  const parts: Record<string, number> = {};
  for (const part of format.formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute };
}

/** The zone's offset from UTC at an instant, in ms. */
function offsetAt(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return asUtc - Math.floor(ms / 60_000) * 60_000;
}

/** The instant a wall-clock time in a zone falls on. */
export function zonedTime(year: number, month: number, day: number, minutes: number, timeZone: string): number {
  const guess = Date.UTC(year, month - 1, day, 0, minutes);
  const first = guess - offsetAt(guess, timeZone);
  const second = guess - offsetAt(first, timeZone);
  return second;
}

/* ---------------------------------------------------------------- windows */

/** Every window a shopper could pick right now, soonest first. */
export function deliveryWindows(rules: SlotsSettings, now: Date): SlotWindow[] {
  if (!rules.enabled) return [];
  const earliest = now.getTime() + rules.leadMinutes * 60_000;
  const today = zonedParts(now.getTime(), rules.timezone);
  const opens = minutesOf(rules.opens);
  const closes = minutesOf(rules.closes);
  const windows: SlotWindow[] = [];

  for (let offset = 0; offset <= rules.daysAhead; offset += 1) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
    if (!rules.days.includes(date.getUTCDay())) continue;
    const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
    const label = date.toISOString().slice(0, 10);
    for (let at = opens; at < closes; at += rules.windowMinutes) {
      const start = zonedTime(year, month, day, at, rules.timezone);
      if (start < earliest) continue;
      const end = zonedTime(year, month, day, Math.min(at + rules.windowMinutes, closes), rules.timezone);
      windows.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), day: label });
    }
  }
  return windows;
}

/** The window starting at this instant, if a shopper may still pick it. */
export function findWindow(rules: SlotsSettings, now: Date, start: string): SlotWindow | null {
  if (!start) return null;
  const wanted = new Date(start).getTime();
  if (!Number.isFinite(wanted)) return null;
  return deliveryWindows(rules, now).find((window) => new Date(window.start).getTime() === wanted) ?? null;
}

/** Marks windows that have reached the limit. `booked` is keyed by start ISO. */
export function markFull(windows: SlotWindow[], booked: Record<string, number>, capacity: number | null): SlotWindow[] {
  if (capacity === null) return windows;
  return windows.map((window) => ({ ...window, full: (booked[window.start] ?? 0) >= capacity }));
}

/* ------------------------------------------------------------- formatting */

/** "6:00 – 7:00 PM", in the store's zone and language. */
export function formatWindowTime(slot: DeliverySlot, timeZone: string, locale: string): string {
  const format = new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" });
  return format.formatRange(new Date(slot.start), new Date(slot.end));
}

/** "Tue, Dec 16", for a yyyy-mm-dd day. */
export function formatDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(
    new Date(`${day}T12:00:00Z`),
  );
}

/** "Tue, Dec 16 · 6:00 – 7:00 PM": a chosen window on receipts and messages. */
export function formatSlot(slot: DeliverySlot, timeZone: string, locale: string): string {
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", month: "short", day: "numeric" }).format(
    new Date(slot.start),
  );
  return `${day} · ${formatWindowTime(slot, timeZone, locale)}`;
}

/** The store's local date for an instant, yyyy-mm-dd. */
export function localDay(at: Date, timeZone: string): string {
  const p = zonedParts(at.getTime(), timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
