"use client";

import { Banknote, Gift, Landmark, Lock, Tag } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cloneElement, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { WhatsAppIcon } from "@/components/icons/brands";
import { buttonClass } from "@/components/ui/button";
import { clearCart, useCartLines } from "@/lib/cart/store";
import { useCartQuote } from "@/lib/cart/useCartQuote";
import type { CartQuote } from "@/lib/domain/cart";
import type { CheckoutErrors } from "@/lib/domain/checkout";
import { discountAmount, productDiscount, type DiscountProblem } from "@/lib/domain/discounts";
import { bestRedemption, pointsToEarn, type Customer } from "@/lib/domain/rewards";
import type { CheckoutMethod } from "@/lib/domain/settings";
import { formatDay, formatWindowTime, localDay, type SlotWindow } from "@/lib/domain/slots";
import { forgetReferral, rememberedReferral } from "@/lib/referral";
import { checkDiscountAction, placeOrderAction, type DiscountReply } from "@/server/actions/storefront";
import { CartLines } from "./CartLines";
import { Receipt, ReceiptLine, ReceiptRule } from "./Receipt";
import { useStore } from "./StoreProvider";

/**
 * Checkout: how to order, who you are, where it goes — then one button whose
 * label and the sentence under it say exactly what happens next.
 */

type Fields = {
  name: string;
  phone: string;
  email: string;
  line1: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  note: string;
};

const EMPTY: Fields = { name: "", phone: "", email: "", line1: "", city: "", region: "", postalCode: "", country: "", note: "" };

/** A little over the server's minimum (src/server/form-token.ts). */
const MIN_FILL_WAIT_MS = 2700;

export function CheckoutForm({
  formToken,
  accounts = false,
  customer = null,
  discounts = false,
  windows = [],
}: {
  formToken: string;
  /** Whether the store has a discount code switched on (shows the code field). */
  discounts?: boolean;
  /** Delivery time windows on offer (empty when the store doesn't use them). */
  windows?: SlotWindow[];
  /** Whether shoppers can log in here (to earn and use points). */
  accounts?: boolean;
  /** The signed-in shopper, if any. */
  customer?: Customer | null;
}) {
  const { t, money, config } = useStore();
  const router = useRouter();
  const { lines, hydrated } = useCartLines();
  const methods = config.checkoutMethods;
  const [method, setMethod] = useState<CheckoutMethod | null>(methods[0] ?? null);
  const [shippingId, setShippingId] = useState<string | null>(config.shippingMethods[0]?.id ?? null);
  const [fields, setFields] = useState<Fields>(() =>
    customer ? { ...EMPTY, name: customer.name, email: customer.email } : EMPTY,
  );
  const [usePoints, setUsePoints] = useState(false);
  const [slot, setSlot] = useState("");
  const [slotDay, setSlotDay] = useState<string | null>(null);
  const [codeText, setCodeText] = useState("");
  const [applied, setApplied] = useState<Extract<DiscountReply, { ok: true }> | null>(null);
  const [codeProblem, setCodeProblem] = useState<DiscountProblem | "rate_limited" | null>(null);
  const [checkingCode, setCheckingCode] = useState(false);
  const [errors, setErrors] = useState<CheckoutErrors>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const { quote: liveQuote, loading } = useCartQuote(lines, hydrated, shippingId);
  // The quote a refused order came back with, until a fresh quote replaces it.
  const [serverQuote, setServerQuote] = useState<{ quote: CartQuote; over: CartQuote | null } | null>(null);
  const quote = serverQuote && serverQuote.over === liveQuote ? serverQuote.quote : liveQuote;
  const mountedAt = useRef(0);
  useEffect(() => {
    mountedAt.current = performance.now();
  }, []);
  // A friend's shared link (?ref=CODE) applies their code here by itself.
  useEffect(() => {
    if (!discounts) return;
    const remembered = rememberedReferral();
    if (!remembered) return;
    let live = true;
    checkDiscountAction(remembered)
      .then((reply) => {
        if (!live) return;
        if (reply.ok) setApplied((current) => current ?? reply);
        else if (reply.problem !== "rate_limited") forgetReferral();
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [discounts]);

  const shipping = config.shippingMethods.find((candidate) => candidate.id === shippingId) ?? null;
  const rewards = config.rewards;
  // The code comes off first (the server works it out again); points then come off what is left.
  const codeShort = applied && quote && applied.minSubtotal !== null ? applied.minSubtotal - quote.subtotal : 0;
  const codeAmount = applied && quote && codeShort <= 0 ? discountAmount(applied, quote.subtotal, quote.shipping?.fee ?? 0) : 0;
  const productsLeft = quote ? Math.max(0, quote.subtotal - productDiscount(applied, codeAmount)) : 0;
  const redemption =
    customer && quote ? bestRedemption(customer.points, productsLeft, rewards) : { points: 0, discount: 0 };
  const discount = usePoints ? redemption.discount : 0;
  const earns = customer && quote ? pointsToEarn(productsLeft, discount, rewards) : 0;
  const set = (key: keyof Fields) => (event: { target: { value: string } }) => {
    setFields((current) => ({ ...current, [key]: event.target.value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  if (!hydrated || (lines.length > 0 && !quote)) {
    return <p className="py-24 text-center text-sm text-ink-3">{t.common.loading}</p>;
  }

  if (lines.length === 0 || !quote) {
    return (
      <div className="py-24 text-center">
        <h2 className="text-xl font-semibold">{t.checkout.emptyTitle}</h2>
        <Link href="/shop" className={buttonClass({ variant: "dark", className: "mt-6" })}>
          {t.common.continueShopping}
        </Link>
      </div>
    );
  }

  if (!method) {
    return <p className="py-24 text-center text-ink-2">{t.checkout.noMethods}</p>;
  }

  async function applyCode() {
    const typed = codeText.trim();
    if (!typed || checkingCode) return;
    setCheckingCode(true);
    setCodeProblem(null);
    try {
      const reply = await checkDiscountAction(typed, { email: fields.email, phone: fields.phone });
      if (reply.ok) {
        setApplied(reply);
        setCodeText("");
      } else {
        setApplied(null);
        setCodeProblem(reply.problem);
      }
    } catch {
      setCodeProblem("not_found");
    } finally {
      setCheckingCode(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setNotice(null);
    const form = new FormData(event.currentTarget);
    try {
      // The server turns away orders sent within seconds of the page loading
      // (a bot's pace). Someone quick with autofill just waits out the rest.
      const wait = MIN_FILL_WAIT_MS - (performance.now() - mountedAt.current);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      const result = await placeOrderAction({
        ...fields,
        method,
        shippingMethodId: shippingId ?? "",
        lines,
        usePoints: Boolean(customer) && usePoints && redemption.points > 0,
        discountCode: applied && codeAmount > 0 ? applied.code : "",
        deliverySlot: slot,
        formToken,
        company: String(form.get("company") ?? ""),
      });
      if (result.ok) {
        clearCart();
        forgetReferral();
        router.push(result.orderUrl);
        return;
      }
      setErrors(result.errors);
      if (result.errors.deliverySlot) {
        // Fetch the windows again: the chosen one has gone or filled up.
        setSlot("");
        router.refresh();
      }
      if (result.quote) setServerQuote({ quote: result.quote, over: liveQuote });
      if (result.message === "discount_invalid") {
        setApplied(null);
        setCodeProblem(result.discountProblem ?? "not_found");
      }
      setNotice(
        result.message === "rate_limited"
          ? t.checkout.rateLimited
          : result.message === "cart_changed"
            ? t.checkout.cartChanged
            : result.message === "points_changed"
              ? t.account.pointsChanged
            : result.message === "discount_invalid"
              ? t.discounts.changed
            : result.message === "failed"
              ? t.checkout.failed
              : null,
      );
      setSubmitting(false);
      const first = document.querySelector<HTMLElement>("[aria-invalid='true']");
      first?.focus();
    } catch {
      setNotice(t.checkout.failed);
      setSubmitting(false);
    }
  }

  const methodIcon: Record<CheckoutMethod, ReactNode> = {
    cod: <Banknote size={20} strokeWidth={1.6} />,
    bank_transfer: <Landmark size={20} strokeWidth={1.6} />,
    whatsapp: <WhatsAppIcon size={19} />,
  };
  const phoneOptional = method === "whatsapp";

  return (
    <form onSubmit={submit} noValidate className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_26rem] lg:gap-14">
      <div className="space-y-10">
        {notice && (
          <p role="alert" className="rounded-[var(--radius-control)] bg-warning-soft px-4 py-3 text-sm font-medium text-warning">
            {notice}
          </p>
        )}

        {rewards.enabled && customer && (
          <div className="rounded-card border border-line bg-canvas p-4 text-sm" data-testid="checkout-points">
            <p className="flex items-center gap-2 font-semibold">
              <Gift size={17} strokeWidth={1.8} /> {t.account.checkoutSignedIn(customer.name || customer.email)}
            </p>
            <p className="mt-1 text-ink-2">{t.account.pointsAvailable(customer.points)}</p>
            {redemption.points > 0 && (
              <label className="mt-3 flex cursor-pointer items-center gap-3 font-medium">
                <input
                  type="checkbox"
                  checked={usePoints}
                  onChange={(event) => setUsePoints(event.target.checked)}
                  className="size-4 accent-[var(--accent)]"
                  data-testid="use-points"
                />
                {t.account.usePoints(redemption.points, money(redemption.discount, "full"))}
              </label>
            )}
            {earns > 0 && <p className="mt-2 text-ink-2">{t.account.willEarn(earns)}</p>}
          </div>
        )}
        {rewards.enabled && accounts && !customer && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-card border border-line bg-canvas p-4 text-sm text-ink-2">
            <Gift size={17} strokeWidth={1.8} className="text-ink" />
            <span className="flex-1">{t.account.checkoutGuest}</span>
            <Link href="/account/login?next=/checkout" className="font-semibold text-ink underline underline-offset-4">
              {t.account.logIn}
            </Link>
            <Link href="/account/signup?next=/checkout" className="font-semibold text-ink underline underline-offset-4">
              {t.account.signUpTitle}
            </Link>
          </p>
        )}

        <Step number={1} title={t.checkout.howToOrder}>
          <div className="grid gap-3">
            {methods.map((option) => (
              <label
                key={option}
                className={`flex cursor-pointer gap-4 rounded-card border p-4 transition-colors ${
                  method === option ? "border-ink bg-canvas" : "border-line hover:border-ink-3"
                }`}
              >
                <input
                  type="radio"
                  name="method"
                  value={option}
                  checked={method === option}
                  onChange={() => setMethod(option)}
                  className="mt-1 size-4 accent-[var(--accent)]"
                />
                <span className="mt-0.5 text-ink">{methodIcon[option]}</span>
                <span>
                  <span className="block font-semibold">{t.checkout.methods[option].title}</span>
                  <span className="block text-sm text-ink-2">{t.checkout.methods[option].text}</span>
                  {option === "whatsapp" && !config.whatsapp.configured && method === "whatsapp" && (
                    <span className="mt-2 block text-xs font-medium text-warning">{t.checkout.whatsappDemo}</span>
                  )}
                </span>
              </label>
            ))}
          </div>
          {errors.method && <FieldError message={t.errors[errors.method]} />}
        </Step>

        <Step number={2} title={t.checkout.contact}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t.checkout.name} error={errors.name && t.errors[errors.name]} className="sm:col-span-2">
              <input name="name" autoComplete="name" value={fields.name} onChange={set("name")} required />
            </Field>
            <Field
              label={t.checkout.phone}
              hint={phoneOptional ? t.checkout.phoneHelpWhatsApp : undefined}
              optional={phoneOptional ? t.common.optional : undefined}
              error={errors.phone && t.errors[errors.phone]}
            >
              <input name="phone" type="tel" autoComplete="tel" inputMode="tel" dir="ltr" value={fields.phone} onChange={set("phone")} />
            </Field>
            <Field label={t.checkout.email} optional={t.common.optional} error={errors.email && t.errors[errors.email]}>
              <input name="email" type="email" autoComplete="email" dir="ltr" value={fields.email} onChange={set("email")} />
            </Field>
          </div>
        </Step>

        <Step number={3} title={t.checkout.delivery}>
          <div className="grid gap-3">
            {config.shippingMethods.map((option) => {
              const waived =
                option.price > 0 &&
                config.freeShippingThreshold !== null &&
                quote.subtotal >= config.freeShippingThreshold;
              return (
                <label
                  key={option.id}
                  className={`flex cursor-pointer items-start gap-4 rounded-card border p-4 transition-colors ${
                    shippingId === option.id ? "border-ink bg-canvas" : "border-line hover:border-ink-3"
                  }`}
                >
                  <input
                    type="radio"
                    name="shipping"
                    value={option.id}
                    checked={shippingId === option.id}
                    onChange={() => setShippingId(option.id)}
                    className="mt-1 size-4 accent-[var(--accent)]"
                  />
                  <span className="flex-1">
                    <span className="block font-semibold">{option.name}</span>
                    {option.description && <span className="block text-sm text-ink-2">{option.description}</span>}
                  </span>
                  <span className="price text-sm font-semibold">
                    {option.price === 0 || waived ? t.checkout.free : money(option.price)}
                    {waived && <s className="ms-2 font-normal text-ink-3">{money(option.price)}</s>}
                  </span>
                </label>
              );
            })}
          </div>
          {errors.shippingMethodId && <FieldError message={t.errors[errors.shippingMethodId]} />}

          {config.slots.enabled && (
            <SlotPicker
              windows={windows}
              asap={config.slots.asap}
              timeZone={config.slots.timezone}
              value={slot}
              day={slotDay}
              onDay={setSlotDay}
              onChange={(value) => {
                setSlot(value);
                setErrors((current) => ({ ...current, deliverySlot: undefined }));
              }}
              error={errors.deliverySlot && t.errors[errors.deliverySlot]}
            />
          )}

          {shipping?.requiresAddress && (
            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <Field label={t.checkout.line1} error={errors.line1 && t.errors[errors.line1]} className="sm:col-span-2">
                <input name="line1" autoComplete="street-address" value={fields.line1} onChange={set("line1")} />
              </Field>
              <Field label={t.checkout.city} error={errors.city && t.errors[errors.city]}>
                <input name="city" autoComplete="address-level2" value={fields.city} onChange={set("city")} />
              </Field>
              <Field label={t.checkout.region} optional={t.common.optional} error={errors.region && t.errors[errors.region]}>
                <input name="region" autoComplete="address-level1" value={fields.region} onChange={set("region")} />
              </Field>
              <Field label={t.checkout.postalCode} optional={t.common.optional} error={errors.postalCode && t.errors[errors.postalCode]}>
                <input name="postalCode" autoComplete="postal-code" value={fields.postalCode} onChange={set("postalCode")} />
              </Field>
              <Field label={t.checkout.country} optional={t.common.optional} error={errors.country && t.errors[errors.country]}>
                <input name="country" autoComplete="country-name" value={fields.country} onChange={set("country")} />
              </Field>
            </div>
          )}

          <Field label={t.checkout.note} optional={t.common.optional} error={errors.note && t.errors[errors.note]} className="mt-6">
            <textarea name="note" rows={3} placeholder={t.checkout.notePlaceholder} value={fields.note} onChange={set("note")} />
          </Field>

          {/* Left empty by people; bots that fill every field give themselves away. */}
          {/* Visually hidden in place: an off-screen offset would scroll sideways in right-to-left languages. */}
          <div aria-hidden="true" className="sr-only">
            <label>
              Company
              <input name="company" tabIndex={-1} autoComplete="off" defaultValue="" />
            </label>
          </div>
        </Step>
      </div>

      <div className="lg:sticky lg:top-24 lg:self-start">
        <Receipt title={t.checkout.summary}>
          <div className={`transition-opacity ${loading ? "opacity-60" : ""}`}>
            {quote.hasIssues && <CartLines quote={quote} compact />}
            {!quote.hasIssues &&
              quote.lines.map((line) => (
                <div key={line.key} className="flex items-center gap-3 py-2">
                  <span className="relative size-12 shrink-0 overflow-hidden rounded-[var(--radius-control)] bg-tile">
                    {line.imageUrl && <Image src={line.imageUrl} alt="" fill sizes="48px" className="object-cover" />}
                    <span className="price absolute -end-0.5 -top-0.5 grid min-w-5 place-items-center rounded-full bg-ink px-1 text-[0.65rem] leading-5 text-paper">
                      {line.quantity}
                    </span>
                  </span>
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="block truncate font-medium">{line.name}</span>
                    {line.variantLabel && <span className="block text-xs text-ink-3">{line.variantLabel}</span>}
                  </span>
                  <span className="font-mono text-sm tabular-nums">{money(line.lineTotal, "full")}</span>
                </div>
              ))}
            <ReceiptRule />
            <ReceiptLine label={t.cart.subtotal} amount={money(quote.subtotal, "full")} />
            <ReceiptLine
              label={shipping ? `${t.cart.shipping} · ${shipping.name}` : t.cart.shipping}
              amount={quote.shipping ? (quote.shipping.fee > 0 ? money(quote.shipping.fee, "full") : t.checkout.free) : "—"}
            />
            {codeAmount > 0 && applied && (
              <ReceiptLine label={t.discounts.line(applied.code)} amount={`−${money(codeAmount, "full")}`} />
            )}
            {discount > 0 && (
              <ReceiptLine label={t.account.discountLine} amount={`−${money(discount, "full")}`} />
            )}
            <ReceiptRule />
            <ReceiptLine
              label={t.cart.total}
              amount={money(Math.max(0, quote.total - codeAmount - discount), "full")}
              strong
            />
          </div>
        </Receipt>

        {(discounts || applied) && (
          <div className="mt-4" data-testid="discount">
            {applied ? (
              <div className="flex items-start justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-3 text-sm">
                <span>
                  <span className="flex items-center gap-2 font-semibold">
                    <Tag size={15} strokeWidth={1.9} />
                    <span dir="ltr">{applied.code}</span>
                  </span>
                  <span className="mt-0.5 block text-ink-2">
                    {codeShort > 0
                      ? t.discounts.minimum(money(codeShort, "full"))
                      : applied.kind === "free_shipping"
                        ? t.discounts.freeShipping
                        : t.discounts.applied}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setApplied(null)}
                  className="text-sm font-semibold underline underline-offset-4 hover:text-ink-2"
                  data-testid="remove-discount"
                >
                  {t.discounts.remove}
                </button>
              </div>
            ) : (
              <>
                <label htmlFor="discount-code" className="mb-1.5 block text-sm font-medium">
                  {t.discounts.label}
                </label>
                <div className="flex gap-2">
                  <input
                    id="discount-code"
                    value={codeText}
                    onChange={(event) => {
                      setCodeText(event.target.value);
                      setCodeProblem(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void applyCode();
                      }
                    }}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    dir="ltr"
                    maxLength={40}
                    aria-invalid={codeProblem ? true : undefined}
                    aria-describedby={codeProblem ? "discount-code-error" : undefined}
                    className={`min-w-0 flex-1 rounded-[var(--radius-control)] border bg-paper px-3.5 py-2.5 text-[0.95rem] uppercase outline-none placeholder:normal-case placeholder:text-ink-3 focus:border-ink ${
                      codeProblem ? "border-danger" : "border-line-strong"
                    }`}
                    data-testid="discount-input"
                  />
                  <button
                    type="button"
                    onClick={() => void applyCode()}
                    disabled={checkingCode || codeText.trim() === ""}
                    className={buttonClass({ variant: "outline" })}
                    data-testid="apply-discount"
                  >
                    {checkingCode ? t.discounts.applying : t.discounts.apply}
                  </button>
                </div>
                {codeProblem && <FieldError id="discount-code-error" message={t.discounts.problems[codeProblem]} />}
              </>
            )}
          </div>
        )}

        <input type="hidden" name="formToken" value={formToken} />
        <button
          type="submit"
          disabled={submitting || !quote.orderable}
          className={buttonClass({
            variant: method === "whatsapp" ? "whatsapp" : "primary",
            size: "lg",
            full: true,
            className: "mt-5",
          })}
          data-testid="place-order"
        >
          {method === "whatsapp" && <WhatsAppIcon size={19} />}
          {submitting ? t.checkout.submitting : t.checkout.submit[method]}
        </button>
        <p className="mt-3 text-sm leading-relaxed text-ink-2">{t.checkout.nextStep[method]}</p>
        <p className="mt-3 flex items-start gap-2 text-xs text-ink-3">
          <Lock size={13} className="mt-0.5 shrink-0" />
          {t.checkout.privacy}
        </p>
      </div>
    </form>
  );
}

function SlotPicker({
  windows,
  asap,
  timeZone,
  value,
  day,
  onDay,
  onChange,
  error,
}: {
  windows: SlotWindow[];
  asap: boolean;
  timeZone: string;
  value: string;
  day: string | null;
  onDay: (day: string) => void;
  onChange: (start: string) => void;
  error?: string;
}) {
  const { t, config } = useStore();
  const locale = config.money.locale;
  const [choosing, setChoosing] = useState(!asap);
  const days = [...new Set(windows.map((window) => window.day))];
  const today = localDay(new Date(), timeZone);
  const tomorrow = new Date(`${today}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const dayName = (candidate: string) =>
    candidate === today ? t.slots.today : candidate === tomorrow.toISOString().slice(0, 10) ? t.slots.tomorrow : formatDay(candidate, locale);
  const shownDay = day && days.includes(day) ? day : days[0];
  const shown = windows.filter((window) => window.day === shownDay);
  const option = (selected: boolean) =>
    `flex cursor-pointer items-start gap-4 rounded-card border p-4 transition-colors ${selected ? "border-ink bg-canvas" : "border-line hover:border-ink-3"}`;

  return (
    <fieldset className="mt-8" data-testid="slot-picker">
      <legend className="mb-3 font-semibold">{t.slots.title}</legend>
      {asap && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={option(!choosing)}>
            <input
              type="radio"
              name="when"
              checked={!choosing}
              onChange={() => {
                setChoosing(false);
                onChange("");
              }}
              className="mt-1 size-4 accent-[var(--accent)]"
              data-testid="slot-asap"
            />
            <span>
              <span className="block font-semibold">{t.slots.asap}</span>
              <span className="block text-sm text-ink-2">{t.slots.asapText}</span>
            </span>
          </label>
          <label className={option(choosing)}>
            <input
              type="radio"
              name="when"
              checked={choosing}
              disabled={windows.length === 0}
              onChange={() => setChoosing(true)}
              className="mt-1 size-4 accent-[var(--accent)]"
              data-testid="slot-choose"
            />
            <span>
              <span className="block font-semibold">{t.slots.choose}</span>
              {windows.length === 0 && <span className="block text-sm text-ink-2">{t.slots.none}</span>}
            </span>
          </label>
        </div>
      )}
      {choosing && windows.length === 0 && !asap && <p className="text-sm text-ink-2">{t.slots.none}</p>}
      {choosing && windows.length > 0 && (
        <div className={asap ? "mt-4" : ""}>
          {days.length > 1 && (
            <div className="mb-3 flex gap-2 overflow-x-auto pb-1" role="tablist">
              {days.map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  role="tab"
                  aria-selected={candidate === shownDay}
                  onClick={() => onDay(candidate)}
                  className={`shrink-0 rounded-full border px-4 py-1.5 text-sm font-medium transition-colors ${
                    candidate === shownDay ? "border-ink bg-ink text-paper" : "border-line hover:border-ink-3"
                  }`}
                >
                  {dayName(candidate)}
                </button>
              ))}
            </div>
          )}
          <div
            className="grid grid-cols-2 gap-2 sm:grid-cols-3"
            role="radiogroup"
            aria-label={shownDay ? t.slots.times(dayName(shownDay)) : undefined}
          >
            {shown.map((window) => {
              const selected = value === window.start;
              return (
                <button
                  key={window.start}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={window.full}
                  onClick={() => onChange(window.start)}
                  className={`rounded-[var(--radius-control)] border px-3 py-2.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    selected ? "border-ink bg-canvas ring-1 ring-ink" : "border-line hover:border-ink-3"
                  }`}
                  data-testid="slot-window"
                >
                  {formatWindowTime(window, timeZone, locale)}
                  {window.full && <span className="block text-xs font-normal text-ink-3">{t.slots.full}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {error && <FieldError message={error} />}
    </fieldset>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-5 flex items-center gap-3 text-lg font-semibold">
        <span className="price grid size-7 place-items-center rounded-full bg-ink text-xs text-paper" aria-hidden="true">
          {number}
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Field({
  label,
  hint,
  optional,
  error,
  className = "",
  children,
}: {
  label: string;
  hint?: string;
  optional?: string;
  error?: string;
  className?: string;
  children: React.ReactElement<React.InputHTMLAttributes<HTMLInputElement>>;
}) {
  // Not derived from the label: in Arabic every label would map to the same id.
  const id = useId();
  const control = cloneElement(children, {
    id,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${id}-error` : hint ? `${id}-hint` : undefined,
    className: `w-full rounded-[var(--radius-control)] border bg-paper px-3.5 py-3 text-[0.95rem] outline-none transition-colors placeholder:text-ink-3 focus:border-ink ${
      error ? "border-danger" : "border-line-strong"
    }`,
  });
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 flex items-baseline justify-between text-sm font-medium">
        {label}
        {optional && <span className="text-xs font-normal text-ink-3">{optional}</span>}
      </label>
      {control}
      {hint && !error && (
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-ink-3">
          {hint}
        </p>
      )}
      {error && <FieldError id={`${id}-error`} message={error} />}
    </div>
  );
}

function FieldError({ message, id }: { message: string; id?: string }) {
  return (
    <p id={id} className="mt-1.5 text-sm font-medium text-danger">
      {message}
    </p>
  );
}
