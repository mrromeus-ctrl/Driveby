import { describe, expect, it } from "vitest";
import { bestRedemption, pointsToEarn, pointsValue, rewardsSettingsSchema } from "./rewards";
import { parseSettings } from "./settings";

const rules = rewardsSettingsSchema.parse({});

describe("reward points", () => {
  it("defaults to 1 point per unit, a 50-point bonus and 100 points = 5 off", () => {
    expect(rules).toMatchObject({ enabled: true, accountsEnabled: true, pointsPerUnit: 1, signupBonus: 50, redeemPoints: 100, redeemValue: 5 });
    expect(parseSettings({}).rewards).toEqual(rules);
  });

  it("spends whole blocks only, limited by the balance and by the products' price", () => {
    expect(bestRedemption(250, 100, rules)).toEqual({ points: 200, discount: 10 });
    expect(bestRedemption(99, 100, rules)).toEqual({ points: 0, discount: 0 });
    expect(bestRedemption(1000, 12, rules)).toEqual({ points: 200, discount: 10 });
    expect(bestRedemption(1000, 4.99, rules)).toEqual({ points: 0, discount: 0 });
    expect(bestRedemption(500, 100, { ...rules, enabled: false })).toEqual({ points: 0, discount: 0 });
  });

  it("earns on what was paid for the products, rounded down", () => {
    expect(pointsToEarn(59.99, 0, rules)).toBe(59);
    expect(pointsToEarn(60, 10, rules)).toBe(50);
    expect(pointsToEarn(60, 10, { ...rules, pointsPerUnit: 3 })).toBe(150);
    expect(pointsToEarn(60, 0, { ...rules, enabled: false })).toBe(0);
  });

  it("values a balance in whole rewards", () => {
    expect(pointsValue(250, rules)).toBe(10);
    expect(pointsValue(99, rules)).toBe(0);
  });
});
