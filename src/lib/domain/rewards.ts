import { z } from "zod";

/**
 * ===========================================================================
 *  REWARD POINTS
 * ===========================================================================
 *
 *  Shoppers with an account earn points on completed orders and get a bonus
 *  when they sign up. At checkout they can turn points into money off, in
 *  whole blocks ("100 points = $5 off").
 *
 *  The arithmetic lives here and only here. The website stores its results
 *  on the order when it is placed; the database then moves the points when
 *  the order is placed, cancelled or completed (see the customer_rewards
 *  migration), so later changes to the rates never rewrite past orders.
 */

const wholeNumber = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

export const rewardsSettingsSchema = z
  .object({
    /** Sign up / log in pages and the account link in the header. */
    accountsEnabled: z.boolean().default(true),
    /** Earning and using points. */
    enabled: z.boolean().default(true),
    /** Points for each whole unit of currency spent on products. */
    pointsPerUnit: wholeNumber(0, 1000, 1),
    /** Points added once, when someone creates an account. */
    signupBonus: wholeNumber(0, 100_000, 50),
    /** Points are spent in blocks of this size… */
    redeemPoints: wholeNumber(1, 1_000_000, 100),
    /** …each worth this much off the products. */
    redeemValue: z.coerce
      .number()
      .finite()
      .min(0.01)
      .max(100_000)
      .transform((value) => Math.round(value * 100) / 100)
      .default(5),
    /** Refer a friend: each account gets a code friends use on their first order. */
    referralsEnabled: z.boolean().default(false),
    /** Percent off the friend's first order (products only). */
    referralPercent: wholeNumber(1, 100, 10),
    /** Points for the customer who shared the code, once that order is completed. */
    referralPoints: wholeNumber(0, 100_000, 200),
  })
  .prefault({});

export type RewardsSettings = z.infer<typeof rewardsSettingsSchema>;

/** Refer a friend works only with accounts and points switched on too. */
export function referralsActive(rules: RewardsSettings): boolean {
  return rules.accountsEnabled && rules.enabled && rules.referralsEnabled;
}

export type Redemption = { points: number; discount: number };

const NONE: Redemption = { points: 0, discount: 0 };

/**
 * The most a balance can take off this subtotal, in whole blocks. Points
 * never pay for delivery and never take the products below zero.
 */
export function bestRedemption(balance: number, subtotal: number, rules: RewardsSettings): Redemption {
  if (!rules.enabled || balance <= 0 || subtotal <= 0) return NONE;
  const byBalance = Math.floor(balance / rules.redeemPoints);
  const bySubtotal = Math.floor((subtotal + 1e-9) / rules.redeemValue);
  const blocks = Math.max(0, Math.min(byBalance, bySubtotal));
  if (blocks === 0) return NONE;
  return {
    points: blocks * rules.redeemPoints,
    discount: Math.round(blocks * rules.redeemValue * 100) / 100,
  };
}

/** Points an order earns once completed: on what was paid for the products. */
export function pointsToEarn(subtotal: number, discount: number, rules: RewardsSettings): number {
  if (!rules.enabled) return 0;
  const paid = Math.max(0, subtotal - discount);
  return Math.max(0, Math.floor(paid * rules.pointsPerUnit + 1e-9));
}

/** What a balance is worth right now, in money. */
export function pointsValue(points: number, rules: RewardsSettings): number {
  const blocks = Math.floor(Math.max(0, points) / rules.redeemPoints);
  return Math.round(blocks * rules.redeemValue * 100) / 100;
}

export type RewardEventKind = "signup" | "earned" | "redeemed" | "returned" | "reclaimed" | "referral";

export type RewardEvent = {
  id: string;
  kind: RewardEventKind;
  /** Signed: positive added to the balance, negative taken from it. */
  points: number;
  orderNumber: number | null;
  createdAt: string;
};

/** A signed-in shopper's account, as the storefront sees it. */
export type Customer = {
  id: string;
  email: string;
  name: string;
  points: number;
  /** Their personal refer-a-friend code ("" if none yet). */
  referralCode?: string;
};

/** The rewards side of an order. `null` on orders placed as a guest. */
export type OrderRewards = {
  customerId: string;
  pointsRedeemed: number;
  /** Money off the products, bought with `pointsRedeemed`. */
  discount: number;
  /** Added to the customer's balance when the order is completed. */
  pointsToEarn: number;
  /** Whether that has happened. */
  credited: boolean;
};

/** Why a sign-up or log-in was refused; worded by the storefront dictionary. */
export type AccountErrorCode =
  | "name_required"
  | "email_invalid"
  | "password_short"
  | "password_mismatch"
  | "exists"
  | "weak_password"
  | "closed"
  | "invalid"
  | "unconfirmed"
  | "rate_limited"
  | "expired"
  | "unavailable";
