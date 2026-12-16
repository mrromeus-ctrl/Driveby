import "server-only";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StoreSettings } from "@/lib/domain/settings";
import { isProduction, localDataDir, publicDemoMode, resendApiKey } from "@/server/env";

/**
 * ===========================================================================
 *  SENDING EMAIL
 * ===========================================================================
 *
 *  The store sends its own emails (order updates, password resets) through
 *  Resend (resend.com), with the API key in the RESEND_API_KEY environment
 *  variable. The sender address is set in the dashboard and must be at a
 *  domain verified in Resend.
 *
 *  On this computer without a key (`npm run dev`), emails are written to
 *  `.data/outbox/` instead, so every flow can be tried and read without
 *  sending anything. The public demo never sends email.
 *
 *  Sending never throws: an email that fails is logged, and the order or
 *  page that triggered it carries on.
 */

export type EmailTransport = "resend" | "outbox";

export type EmailMessage = {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Where replies go: the store's contact email. */
  replyTo?: string;
};

export type SendResult = { ok: true } | { ok: false; reason: "not_configured" | "no_sender" | "failed"; detail?: string };

export function emailTransport(): EmailTransport | null {
  if (publicDemoMode()) return null;
  if (resendApiKey()) return "resend";
  return isProduction() ? null : "outbox";
}

/** Whether emails can go out right now with these settings. */
export function emailReady(settings: StoreSettings): boolean {
  const transport = emailTransport();
  if (transport === "outbox") return true;
  return transport === "resend" && settings.emails.fromAddress !== "";
}

const SIMPLE_EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** `"My Store" <orders@example.com>`, with the name made header-safe. */
function fromHeader(settings: StoreSettings): string {
  const name = settings.store.name.replace(/["\\\r\n<>]/g, "").trim();
  return name ? `"${name}" <${settings.emails.fromAddress}>` : settings.emails.fromAddress;
}

export async function sendEmail(settings: StoreSettings, message: EmailMessage): Promise<SendResult> {
  const transport = emailTransport();
  if (!transport) return { ok: false, reason: "not_configured" };
  if (!SIMPLE_EMAIL.test(message.to)) return { ok: false, reason: "failed", detail: "invalid recipient" };
  const replyTo = message.replyTo && SIMPLE_EMAIL.test(message.replyTo) ? message.replyTo : undefined;
  const subject = message.subject.replace(/[\r\n]+/g, " ").slice(0, 200);

  if (transport === "outbox") {
    try {
      const dir = path.join(localDataDir(), "outbox");
      await mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const slug = subject.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 50);
      const file = path.join(dir, `${stamp}-${slug}.html`);
      const header = `<!--\nTo: ${message.to}\nReply-To: ${replyTo ?? ""}\nSubject: ${subject}\n-->\n`;
      await writeFile(file, header + message.html, { mode: 0o600 });
      console.info(`[email] not sent (no RESEND_API_KEY): saved "${subject}" to ${path.relative(process.cwd(), file)}`);
      return { ok: true };
    } catch (error) {
      console.error("[email] could not save to the outbox:", error);
      return { ok: false, reason: "failed" };
    }
  }

  if (!settings.emails.fromAddress) return { ok: false, reason: "no_sender" };
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendApiKey()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: fromHeader(settings),
        to: [message.to],
        subject,
        html: message.html,
        text: message.text,
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    const detail = typeof body?.message === "string" ? body.message.slice(0, 300) : `status ${response.status}`;
    console.error(`[email] Resend refused "${subject}": ${detail}`);
    return { ok: false, reason: "failed", detail };
  } catch (error) {
    console.error(`[email] "${subject}" could not be sent:`, error);
    return { ok: false, reason: "failed", detail: "The email service could not be reached." };
  }
}
