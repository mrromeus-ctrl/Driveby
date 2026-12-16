import "server-only";
import type { CheckoutErrorCode } from "@/lib/domain/checkout";
import type { StoreSettings } from "@/lib/domain/settings";
import { deliveryWindows, findWindow, markFull, type DeliverySlot, type SlotWindow } from "@/lib/domain/slots";
import { getBackend } from "@/server/backend";

/**
 * Delivery time windows on the storefront. Which windows exist comes from
 * the settings; how full each one is comes from the orders (Supabase only).
 */

async function bookings(from: string): Promise<Record<string, number>> {
  try {
    const count = getBackend().public.slotBookings;
    return count ? await count(from) : {};
  } catch (error) {
    console.error("[checkout] could not count delivery time bookings:", error);
    return {};
  }
}

/** The windows to offer at checkout right now, with full ones marked. */
export async function offeredWindows(settings: StoreSettings, now = new Date()): Promise<SlotWindow[]> {
  const windows = deliveryWindows(settings.slots, now);
  if (windows.length === 0 || settings.slots.capacity === null) return windows;
  return markFull(windows, await bookings(windows[0].start), settings.slots.capacity);
}

/** Checks the window a shopper sent ("" = as soon as possible). */
export async function checkSlot(
  settings: StoreSettings,
  chosen: string,
  now = new Date(),
): Promise<{ ok: true; slot: DeliverySlot | null } | { ok: false; error: CheckoutErrorCode }> {
  const rules = settings.slots;
  if (!rules.enabled) return { ok: true, slot: null };
  if (chosen === "") {
    if (rules.asap || deliveryWindows(rules, now).length === 0) return { ok: true, slot: null };
    return { ok: false, error: "slot_required" };
  }
  const window = findWindow(rules, now, chosen);
  if (!window) return { ok: false, error: "slot_unavailable" };
  if (rules.capacity !== null) {
    const booked = await bookings(window.start);
    if ((booked[window.start] ?? 0) >= rules.capacity) return { ok: false, error: "slot_full" };
  }
  return { ok: true, slot: { start: window.start, end: window.end } };
}
