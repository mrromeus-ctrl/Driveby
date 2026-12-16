import { describe, expect, it } from "vitest";
import {
  customerKeys,
  discountAmount,
  discountFormSchema,
  discountProblem,
  normalizeCode,
  productDiscount,
  type DiscountCode,
} from "./discounts";

const code = (fields: Partial<DiscountCode> = {}): DiscountCode => ({
  id: "c1",
  code: "SAVE10",
  kind: "percent",
  value: 10,
  minSubtotal: null,
  expiresAt: null,
  maxUses: null,
  oncePerCustomer: false,
  uses: 0,
  active: true,
  createdAt: "2026-12-01T00:00:00Z",
  ...fields,
});

const now = new Date("2026-12-17T12:00:00Z");
const ok = { subtotal: 60, now, usedByCustomer: false };

describe("normalizeCode", () => {
  it("folds what shoppers type to the stored form", () => {
    expect(normalizeCode(" save 10 ")).toBe("SAVE10");
    expect(normalizeCode("ｓａｖｅ１０")).toBe("SAVE10");
    expect(normalizeCode(42)).toBe("");
  });
});

describe("discountAmount", () => {
  it("works out percent, fixed and free-delivery amounts", () => {
    expect(discountAmount(code(), 59.99, 6)).toBe(6);
    expect(discountAmount(code({ kind: "amount", value: 5 }), 60, 6)).toBe(5);
    expect(discountAmount(code({ kind: "amount", value: 80 }), 60, 6)).toBe(60);
    expect(discountAmount(code({ kind: "free_shipping", value: 0 }), 60, 6)).toBe(6);
    expect(discountAmount(code({ kind: "free_shipping", value: 0 }), 60, 0)).toBe(0);
    expect(discountAmount(code(), 0, 6)).toBe(0);
  });

  it("counts only product discounts against the products", () => {
    expect(productDiscount(code(), 6)).toBe(6);
    expect(productDiscount(code({ kind: "free_shipping" }), 6)).toBe(0);
    expect(productDiscount(null, 6)).toBe(0);
  });
});

describe("discountProblem", () => {
  it("accepts a usable code", () => {
    expect(discountProblem(code(), ok)).toBeNull();
  });

  it("names what stops a code", () => {
    expect(discountProblem(null, ok)).toBe("not_found");
    expect(discountProblem(code({ active: false }), ok)).toBe("not_found");
    expect(discountProblem(code({ expiresAt: "2026-12-17T11:59:00Z" }), ok)).toBe("expired");
    expect(discountProblem(code({ maxUses: 3, uses: 3 }), ok)).toBe("used_up");
    expect(discountProblem(code({ minSubtotal: 75 }), ok)).toBe("minimum");
    expect(discountProblem(code({ oncePerCustomer: true }), { ...ok, usedByCustomer: true })).toBe("already_used");
  });
});

describe("customerKeys", () => {
  it("matches the database's way of naming a customer", () => {
    expect(customerKeys("u1", { email: " Ana@Mail.example ", phone: "+44 (7700) 900-123" })).toEqual([
      "u:u1",
      "e:ana@mail.example",
      "p:447700900123",
    ]);
    expect(customerKeys(null, { email: "", phone: "12" })).toEqual([]);
  });
});

describe("discountFormSchema", () => {
  const base = { code: "summer-24", kind: "percent", value: "15", minSubtotal: "", expiresAt: "", maxUses: "", oncePerCustomer: false, active: true };

  it("cleans up a valid form", () => {
    const parsed = discountFormSchema.parse(base);
    expect(parsed).toMatchObject({ code: "SUMMER-24", value: 15, minSubtotal: null, expiresAt: null, maxUses: null });
    expect(discountFormSchema.parse({ ...base, kind: "free_shipping", value: "" }).value).toBe(0);
  });

  it("refuses impossible values", () => {
    expect(discountFormSchema.safeParse({ ...base, code: "x" }).success).toBe(false);
    expect(discountFormSchema.safeParse({ ...base, value: "120" }).success).toBe(false);
    expect(discountFormSchema.safeParse({ ...base, kind: "amount", value: "0" }).success).toBe(false);
    expect(discountFormSchema.safeParse({ ...base, maxUses: "1.5" }).success).toBe(false);
    expect(discountFormSchema.safeParse({ ...base, expiresAt: "soon" }).success).toBe(false);
  });
});
