"use client";

import { useSyncExternalStore } from "react";
import { parseSavedIds, toggleSaved } from "@/lib/domain/wishlist";
import { setSavedAction, syncWishlistAction } from "@/server/actions/wishlist";

/**
 * ===========================================================================
 *  SAVED PRODUCTS (client side)
 * ===========================================================================
 *
 *  Like the bag, the list lives in localStorage and holds only product ids.
 *  It also remembers whose list it is:
 *    • account null — a guest's list, kept on this device only;
 *    • account id   — a copy of a signed-in shopper's list, which lives in
 *      their account. Every change is sent to the account as well.
 *
 *  When a shopper signs in, `syncSaved` moves the guest list into their
 *  account and takes the account's list. When they sign out, the account's
 *  copy is dropped from the device, so the next person doesn't see it.
 */

const STORAGE_KEY = "storefront.saved.v1";

type Snapshot = { ids: string[]; account: string | null; hydrated: boolean };

const SERVER_SNAPSHOT: Snapshot = { ids: [], account: null, hydrated: false };

let snapshot: Snapshot = SERVER_SNAPSHOT;
let started = false;
const listeners = new Set<() => void>();

function emit(next: Snapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function readStorage(): Snapshot {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as { ids?: unknown; account?: unknown }) : {};
    const account = typeof parsed.account === "string" && parsed.account ? parsed.account : null;
    return { ids: parseSavedIds(parsed.ids), account, hydrated: true };
  } catch {
    return { ids: [], account: null, hydrated: true };
  }
}

function write(next: Omit<Snapshot, "hydrated">) {
  try {
    if (next.ids.length === 0 && next.account === null) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ids: next.ids, account: next.account }));
  } catch {
    // Private mode or a full disk: the list still works for this visit.
  }
  emit({ ...next, hydrated: true });
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  emit(readStorage());
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY || event.key === null) emit(readStorage());
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  start();
  return () => listeners.delete(listener);
}

export function useSaved(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot, () => SERVER_SNAPSHOT);
}

/** Saves or un-saves a product; returns whether it is now saved. */
export function toggleSavedProduct(productId: string): boolean {
  start();
  const saved = !snapshot.ids.includes(productId.toLowerCase());
  const { account } = snapshot;
  write({ ids: toggleSaved(snapshot.ids, productId, saved), account });
  if (account) {
    setSavedAction(productId, saved)
      .then((result) => {
        // The account didn't take it (signed out elsewhere, say): start again from the account.
        if (!result.ok) void syncSaved(true);
      })
      .catch(() => undefined);
  }
  return saved;
}

let syncing: Promise<void> | null = null;

/**
 * Lines the device's list up with the session: `signedIn` comes from the
 * server (does this request carry a shopper session?).
 */
export function syncSaved(signedIn: boolean): Promise<void> {
  start();
  if (!signedIn) {
    if (snapshot.account !== null) write({ ids: [], account: null });
    return Promise.resolve();
  }
  if (syncing) return syncing;
  const guestIds = snapshot.account === null ? snapshot.ids : [];
  syncing = syncWishlistAction(guestIds)
    .then((result) => {
      if (result.account) write({ ids: parseSavedIds(result.ids), account: result.account });
      else if (snapshot.account !== null) write({ ids: [], account: null });
    })
    .catch(() => undefined)
    .finally(() => {
      syncing = null;
    });
  return syncing;
}
