import "server-only";
import { formatSlot } from "@/lib/domain/slots";
import { formatMoney } from "@/lib/domain/money";
import { moneyFormatOf, type StoreSettings } from "@/lib/domain/settings";
import type { Order, OrderStatus } from "@/lib/domain/types";
import { directionOf, getDictionary } from "@/lib/i18n";
import { emailReady, sendEmail, type EmailMessage } from "@/server/email";

/**
 * ===========================================================================
 *  THE STORE'S EMAILS
 * ===========================================================================
 *
 *  What goes out, and when:
 *
 *    website order placed   → "Thanks for your order" to the shopper
 *                             and "New order" to the store's contact email
 *    WhatsApp order received→ "Thanks for your order" (once the owner marks it)
 *    confirmed              → "Your order is confirmed"
 *    fulfilled (delivery)   → "Your order is on its way"
 *    completed with points  → "You earned N points"
 *    cancelled              → "Your order was cancelled" (+ points given back)
 *    forgot password        → a link to choose a new one
 *
 *  Shopper emails are in the store's language; the owner's are in English,
 *  like the dashboard. Each can be switched off in Settings → Emails, and
 *  only orders with an email address get one.
 */

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

type Block = { html: string; text: string };

type Layout = {
  settings: StoreSettings;
  origin: string;
  title: string;
  paragraphs: string[];
  blocks?: Block[];
  button?: { label: string; href: string };
  after?: string[];
  /** The store's language, or English for the owner's emails. */
  english?: boolean;
};

function render({ settings, origin, title, paragraphs, blocks = [], button, after = [], english }: Layout): Pick<EmailMessage, "html" | "text"> {
  const language = english ? "en" : settings.store.language;
  const t = getDictionary(language);
  const accent = settings.theme.accent;
  const store = settings.store.name;
  const logo = settings.store.logoUrl
    ? /^https:\/\//.test(settings.store.logoUrl)
      ? settings.store.logoUrl
      : `${origin}${settings.store.logoUrl}`
    : "";
  const brand = logo
    ? `<img src="${escape(logo)}" alt="${escape(store)}" height="40" style="display:block;height:40px;max-width:200px;border:0">`
    : `<span style="font-size:18px;font-weight:700;letter-spacing:-0.01em;color:#111">${escape(store)}</span>`;
  const p = (text: string, muted = false) =>
    `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:${muted ? "#666" : "#222"}">${escape(text)}</p>`;
  const footer = [english ? "" : t.emails.replyHint, [store, settings.contact.address].filter(Boolean).join(" · ")].filter(Boolean);

  const html = `<!doctype html>
<html lang="${language}" dir="${directionOf(language)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f4f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f2"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px">
<tr><td style="padding:28px 32px 8px">${brand}</td></tr>
<tr><td style="padding:16px 32px 28px">
<h1 style="margin:0 0 16px;font-size:24px;line-height:1.25;color:#111">${escape(title)}</h1>
${paragraphs.map((text) => p(text)).join("\n")}
${blocks.map((block) => block.html).join("\n")}
${button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 8px"><tr><td style="border-radius:10px;background:${accent}"><a href="${escape(button.href)}" style="display:inline-block;padding:13px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none">${escape(button.label)}</a></td></tr></table>` : ""}
${after.map((text) => p(text, true)).join("\n")}
</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px"><tr><td style="padding:16px 32px;font-size:12px;line-height:1.5;color:#888">${footer.map(escape).join("<br>")}</td></tr></table>
</td></tr></table>
</body>
</html>`;

  const text = [
    title,
    "",
    ...paragraphs,
    ...blocks.map((block) => `\n${block.text}`),
    ...(button ? ["", `${button.label}: ${button.href}`] : []),
    ...(after.length ? ["", ...after] : []),
    "",
    "--",
    ...footer,
  ].join("\n");

  return { html, text };
}

/** The items, totals, delivery and payment of an order. */
function orderSummary(order: Order, settings: StoreSettings, english = false): Block {
  const t = getDictionary(english ? "en" : settings.store.language);
  const labels = t.whatsapp;
  const money = (amount: number) => formatMoney(amount, moneyFormatOf(settings), "full");
  const discount = order.rewards?.discount ?? 0;

  const rows: [string, string, boolean?][] = order.items.map((item) => [
    `${item.name}${item.variantLabel ? ` (${item.variantLabel})` : ""} × ${item.quantity}`,
    money(item.lineTotal),
  ]);
  const totals: [string, string, boolean?][] = [[labels.subtotal, money(order.subtotal)]];
  if (order.shippingMethod) {
    totals.push([
      order.shippingMethod.name.trim().toLowerCase() === labels.delivery.toLowerCase()
        ? labels.delivery
        : `${labels.delivery} · ${order.shippingMethod.name}`,
      order.shippingFee > 0 ? money(order.shippingFee) : labels.free,
    ]);
  }
  if (order.discount && order.discount.amount > 0) {
    totals.push([`${labels.codeDiscount} (${order.discount.code})`, `−${money(order.discount.amount)}`]);
  }
  if (discount > 0) totals.push([labels.pointsDiscount, `−${money(discount)}`]);
  totals.push([labels.total, money(order.total), true]);

  const row = ([label, value, strong]: [string, string, boolean?], top = false) =>
    `<tr><td style="padding:6px 0;font-size:14px;color:#222;${top ? "border-top:1px solid #e6e6e3;" : ""}${strong ? "font-weight:700;" : ""}">${escape(label)}</td><td align="right" style="padding:6px 0;font-size:14px;color:#222;white-space:nowrap;${top ? "border-top:1px solid #e6e6e3;" : ""}${strong ? "font-weight:700;" : ""}">${escape(value)}</td></tr>`;

  const address = order.address
    ? [order.address.line1, [order.address.postalCode, order.address.city].filter(Boolean).join(" "), order.address.region, order.address.country]
        .filter(Boolean)
        .join(", ")
    : "";
  const details: [string, string][] = [[labels.payment, labels.paymentMethods[order.paymentMethod]]];
  if (order.deliverySlot) {
    details.push([labels.deliveryTime, formatSlot(order.deliverySlot, settings.slots.timezone, moneyFormatOf(settings).locale)]);
  }
  if (address) details.push([labels.address, address]);

  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:10px 0 6px;border-collapse:collapse">
<tr><td colspan="2" style="padding:0 0 6px;font-size:13px;font-weight:700;color:#666;text-transform:uppercase;letter-spacing:0.04em">${escape(t.emails.orderLabel(order.number))}</td></tr>
${rows.map((r) => row(r)).join("\n")}
${totals.map((r, index) => row(r, index === 0)).join("\n")}
</table>
${details.map(([label, value]) => `<p style="margin:10px 0 0;font-size:14px;line-height:1.5;color:#222"><strong>${escape(label)}:</strong> ${escape(value)}</p>`).join("\n")}`;

  const text = [
    t.emails.orderLabel(order.number),
    ...rows.map(([label, value]) => `${label}: ${value}`),
    ...totals.map(([label, value]) => `${label}: ${value}`),
    ...details.map(([label, value]) => `${label}: ${value}`),
  ].join("\n");

  return { html, text };
}

function bankDetails(order: Order, settings: StoreSettings): Block | null {
  const instructions = settings.checkout.bankTransferInstructions;
  if (order.paymentMethod !== "bank_transfer" || !instructions) return null;
  const title = getDictionary(settings.store.language).emails.bankTransfer;
  return {
    html: `<div style="margin:18px 0 0;padding:14px 16px;border-radius:10px;background:#f4f4f2"><p style="margin:0 0 6px;font-size:14px;font-weight:700;color:#222">${escape(title)}</p><p style="margin:0;font-size:14px;line-height:1.5;color:#222;white-space:pre-line">${escape(instructions)}</p></div>`,
    text: `${title}\n${instructions}`,
  };
}

function send(settings: StoreSettings, to: string, subject: string, body: Pick<EmailMessage, "html" | "text">, replyTo?: string) {
  return sendEmail(settings, { to, subject, ...body, replyTo: replyTo ?? (settings.contact.email || undefined) });
}

/* ----------------------------------------------------------------- orders */

/** Right after a website order is saved. Never throws. */
export async function notifyOrderPlaced(order: Order, settings: StoreSettings, links: { origin: string; orderUrl: string }) {
  if (order.status !== "received" || !emailReady(settings)) return;
  const { origin, orderUrl } = links;
  try {
    const jobs: Promise<unknown>[] = [];
    if (settings.emails.orderConfirmation && order.customer.email) jobs.push(sendReceived(order, settings, origin, orderUrl));
    if (settings.emails.notifyOwner && settings.contact.email) {
      const money = formatMoney(order.total, moneyFormatOf(settings), "full");
      const customer = [order.customer.name, order.customer.phone, order.customer.email].filter(Boolean).join(" · ");
      jobs.push(
        send(
          settings,
          settings.contact.email,
          `New order #${order.number} — ${money}`,
          render({
            settings,
            origin,
            english: true,
            title: `New order #${order.number}`,
            paragraphs: [`From ${customer}.`, ...(order.customerNote ? [`Note: “${order.customerNote}”`] : [])],
            blocks: [orderSummary(order, settings, true)],
            button: { label: "Open it in your dashboard", href: `${origin}/admin/orders/${order.id}` },
            after: ["Confirm it with the customer, then mark it Confirmed to reserve the stock."],
          }),
          order.customer.email || undefined,
        ),
      );
    }
    await Promise.all(jobs);
  } catch (error) {
    console.error("[email] order emails failed:", error);
  }
}

function sendReceived(order: Order, settings: StoreSettings, origin: string, orderUrl: string | null) {
  const t = getDictionary(settings.store.language).emails;
  const note = settings.checkout.confirmationNote;
  const bank = bankDetails(order, settings);
  return send(
    settings,
    order.customer.email,
    t.received.subject(order.number),
    render({
      settings,
      origin,
      title: t.received.title,
      paragraphs: [t.greeting(order.customer.name), t.received.text, ...(note ? [note] : [])],
      blocks: [orderSummary(order, settings), ...(bank ? [bank] : [])],
      button: orderUrl
        ? { label: t.viewOrder, href: orderUrl }
        : order.rewards?.customerId
          ? { label: t.viewAccount, href: `${origin}/account` }
          : undefined,
    }),
  );
}

/** After the owner moves an order along. Never throws. */
export async function notifyStatusChange(order: Order, from: OrderStatus, settings: StoreSettings, origin: string) {
  if (!settings.emails.statusUpdates || !order.customer.email || !emailReady(settings)) return;
  const t = getDictionary(settings.store.language).emails;
  const accountButton = order.rewards?.customerId ? { label: t.viewAccount, href: `${origin}/account` } : undefined;
  const greeting = t.greeting(order.customer.name);

  try {
    switch (order.status) {
      case "received":
        // A WhatsApp order the owner has now got: the shopper's "thank you".
        if (from === "prepared" || from === "opened") {
          if (settings.emails.orderConfirmation) await sendReceived(order, settings, origin, null);
        }
        return;
      case "confirmed":
        await send(
          settings,
          order.customer.email,
          t.confirmed.subject(order.number),
          render({
            settings,
            origin,
            title: t.confirmed.title,
            paragraphs: [greeting, t.confirmed.text],
            blocks: [orderSummary(order, settings)],
            button: accountButton,
          }),
        );
        return;
      case "fulfilled":
        // Pickup orders are marked fulfilled when collected: nothing to say.
        if (!order.address) return;
        await send(
          settings,
          order.customer.email,
          t.shipped.subject(order.number),
          render({ settings, origin, title: t.shipped.title, paragraphs: [greeting, t.shipped.text], button: accountButton }),
        );
        return;
      case "completed": {
        const points = order.rewards?.credited ? order.rewards.pointsToEarn : 0;
        if (points <= 0 || !settings.rewards.enabled) return;
        await send(
          settings,
          order.customer.email,
          t.completed.subject(points),
          render({
            settings,
            origin,
            title: t.completed.title(points),
            paragraphs: [greeting, t.completed.text(order.number)],
            button: accountButton,
          }),
        );
        return;
      }
      case "cancelled": {
        const returned = order.rewards?.pointsRedeemed ?? 0;
        await send(
          settings,
          order.customer.email,
          t.cancelled.subject(order.number),
          render({
            settings,
            origin,
            title: t.cancelled.title,
            paragraphs: [greeting, t.cancelled.text, ...(returned > 0 ? [t.cancelled.pointsBack(returned)] : [])],
            button: returned > 0 ? accountButton : undefined,
          }),
        );
        return;
      }
      default:
        return;
    }
  } catch (error) {
    console.error("[email] order update email failed:", error);
  }
}

/* --------------------------------------------------------------- accounts */

export function sendPasswordReset(settings: StoreSettings, input: { to: string; name: string; link: string; origin: string }) {
  const t = getDictionary(settings.store.language).emails;
  return send(
    settings,
    input.to,
    t.reset.subject(settings.store.name),
    render({
      settings,
      origin: input.origin,
      title: t.reset.title,
      paragraphs: [t.greeting(input.name), t.reset.text],
      button: { label: t.reset.button, href: input.link },
      after: [t.reset.ignore],
    }),
  );
}

/** The dashboard's "Send a test email". */
export function sendTestEmail(settings: StoreSettings, to: string, origin: string) {
  return send(
    settings,
    to,
    `Test email from ${settings.store.name}`,
    render({
      settings,
      origin,
      english: true,
      title: "Your store can send emails",
      paragraphs: [
        "This is a test from your store's dashboard. Order updates and password resets will look like this and come from the same address.",
      ],
      button: { label: "Visit your store", href: origin },
    }),
  );
}
