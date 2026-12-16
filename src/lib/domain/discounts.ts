import { z } from "zod";
import { roundMoney } from "./money";

/**
 * ===========================================================================
 *  DISCOUNT CODES
 * ===========================================================================
 *
 *  The owner creates codes in the dashboard; a shopper types one at checkout.
 *  The server works out the amount from the code and the live quote, the
 *  same way it prices everything else. The database enforces the limits
 *  again as the order is saved (see the discount_codes migration), so a
 *  code that ran out a moment ago is refused even if the page still shows it.
 *
 *  How a code combines with reward points: the code comes off first, and
 *  points can then be spent on what is left of the products.
 */

export const DISCOUNT_KINDS = ["percent", "amount", "free_shipping"] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];

export type DiscountCode = {
  id: string;
  /** Upper case: A–Z, 0–9, - and _. */
  code: string;
  kind: DiscountKind;
  /** Percent (1–100) or an amount of money; 0 for free delivery. */
  value: number;
  minSubtotal: number | null;
  /** ISO date-time, or null for no end. */
  expiresAt: string | null;
  maxUses: number | null;
  oncePerCustomer: boolean;
  uses: number;
  active: boolean;
  createdAt: string;
};

/** The code an order used, as stored on it. */
export type OrderDiscount = {
  codeId: string | null;
  code: string;
  /** Money it took off (for free delivery: the delivery fee). */
  amount: number;
};

export const CODE_PATTERN = /^[A-Z0-9_-]{3,30}$/;

/** What a shopper typed, folded to how codes are stored ("save 10" → "SAVE10"). */
export function normalizeCode(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").toUpperCase().replace(/\s+/g, "").slice(0, 40);
}

export type DiscountProblem =
  | "not_found"
  | "expired"
  | "minimum"
  | "used_up"
  | "already_used"
  /** A refer-a-friend code, from someone who has ordered before. */
  | "first_order"
  /** A refer-a-friend code, used by its own owner. */
  | "own_code";

/** Why a code can't be used on this order right now, or null if it can. */
export function discountProblem(
  code: DiscountCode | null,
  context: { subtotal: number; now: Date; usedByCustomer: boolean },
): DiscountProblem | null {
  if (!code || !code.active) return "not_found";
  if (code.expiresAt !== null && new Date(code.expiresAt).getTime() <= context.now.getTime()) return "expired";
  if (code.maxUses !== null && code.uses >= code.maxUses) return "used_up";
  if (code.minSubtotal !== null && context.subtotal < code.minSubtotal) return "minimum";
  if (code.oncePerCustomer && context.usedByCustomer) return "already_used";
  return null;
}

/** Money a code takes off: from the products, or the delivery fee for free delivery. */
export function discountAmount(code: Pick<DiscountCode, "kind" | "value">, subtotal: number, shippingFee: number): number {
  if (subtotal <= 0) return 0;
  if (code.kind === "free_shipping") return roundMoney(Math.max(0, shippingFee));
  if (code.kind === "percent") return roundMoney((subtotal * Math.min(100, Math.max(0, code.value))) / 100);
  return roundMoney(Math.min(subtotal, Math.max(0, code.value)));
}

/** The part of a code's discount that comes off the products (not delivery). */
export function productDiscount(code: Pick<DiscountCode, "kind"> | null, amount: number): number {
  return code && code.kind !== "free_shipping" ? amount : 0;
}

/** Who placed an order, the way "once per customer" compares it (same as the database). */
export function customerKeys(customerId: string | null, customer: { email: string; phone: string }): string[] {
  const keys: string[] = [];
  if (customerId) keys.push(`u:${customerId}`);
  const email = customer.email.trim().toLowerCase();
  if (email) keys.push(`e:${email}`);
  const digits = customer.phone.replace(/\D/g, "");
  if (digits.length >= 6) keys.push(`p:${digits}`);
  return keys;
}

/* ------------------------------------------------------------- dashboard */

const optionalNumber = z.preprocess(
  (value) => (value === "" || value === null || value === undefined ? null : Number(value)),
  z.number().finite().nullable(),
);

export const discountFormSchema = z
  .object({
    code: z
      .string()
      .transform((value) => normalizeCode(value))
      .refine((value) => CODE_PATTERN.test(value), "Use 3 to 30 letters, numbers, - or _ (no spaces)."),
    kind: z.enum(DISCOUNT_KINDS),
    value: z.preprocess((value) => (value === "" || value === undefined ? 0 : Number(value)), z.number().finite()),
    minSubtotal: optionalNumber.refine((value) => value === null || value >= 0, "Enter 0 or more."),
    expiresAt: z
      .string()
      .trim()
      .max(40)
      .transform((value) => (value === "" ? null : value))
      .refine((value) => value === null || !Number.isNaN(new Date(value).getTime()), "Enter a valid date."),
    maxUses: optionalNumber.refine(
      (value) => value === null || (Number.isInteger(value) && value > 0 && value <= 1_000_000),
      "Enter a whole number above 0.",
    ),
    oncePerCustomer: z.boolean(),
    active: z.boolean(),
  })
  .superRefine((input, context) => {
    if (input.kind === "percent" && !(input.value > 0 && input.value <= 100)) {
      context.addIssue({ code: "custom", path: ["value"], message: "Enter a percentage from 1 to 100." });
    }
    if (input.kind === "amount" && !(input.value > 0 && input.value <= 1_000_000)) {
      context.addIssue({ code: "custom", path: ["value"], message: "Enter an amount above 0." });
    }
  })
  .transform((input) => ({
    ...input,
    value: input.kind === "free_shipping" ? 0 : roundMoney(input.value),
    minSubtotal: input.minSubtotal === null ? null : roundMoney(input.minSubtotal),
  }));

export type DiscountInput = z.output<typeof discountFormSchema>;

/** A one-line description, for the dashboard list. */
export function describeDiscount(code: Pick<DiscountCode, "kind" | "value">, money: (amount: number) => string): string {
  if (code.kind === "percent") return `${code.value}% off`;
  if (code.kind === "amount") return `${money(code.value)} off`;
  return "Free delivery";
}
