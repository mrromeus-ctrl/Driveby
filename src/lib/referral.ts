/**
 * A refer-a-friend code from a shared link (?ref=CODE), kept in this browser
 * for 30 days so the checkout can apply it, even after browsing around.
 */

const KEY = "storefront.ref.v1";
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const SHAPE = /^[A-Z0-9]{6,12}$/;

export function rememberReferral(raw: string | null): void {
  const code = (raw ?? "").trim().toUpperCase();
  if (!SHAPE.test(code)) return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ code, at: Date.now() }));
  } catch {
    // Private browsing: the code can still be typed at checkout.
  }
}

export function rememberedReferral(): string | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as { code?: unknown; at?: unknown } | null;
    if (!stored || typeof stored.code !== "string" || typeof stored.at !== "number") return null;
    if (Date.now() - stored.at > KEEP_MS || !SHAPE.test(stored.code)) return null;
    return stored.code;
  } catch {
    return null;
  }
}

export function forgetReferral(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing to forget.
  }
}
