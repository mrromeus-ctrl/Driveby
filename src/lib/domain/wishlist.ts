/**
 * The wishlist ("Saved"): product ids a shopper wants to come back to.
 * Only ids are kept, never names or prices, so a saved product always shows
 * as it is today. Ids from a browser are untrusted: everything goes through
 * `parseSavedIds`.
 */

export const MAX_SAVED = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Clean, unique product ids, newest first, at most MAX_SAVED. */
export function parseSavedIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.toLowerCase();
    if (UUID.test(id)) seen.add(id);
    if (seen.size >= MAX_SAVED) break;
  }
  return [...seen];
}

/** Adds (to the front) or removes a product. */
export function toggleSaved(ids: string[], productId: string, saved: boolean): string[] {
  const id = productId.toLowerCase();
  const rest = ids.filter((candidate) => candidate !== id);
  return saved ? [id, ...rest].slice(0, MAX_SAVED) : rest;
}
