import { beforeEach, describe, expect, it, vi } from "vitest";
import { settingsSchema } from "@/lib/domain/settings";
import type { Order } from "@/lib/domain/types";

/**
 * Which order emails go out, to whom, and that what a shopper typed can't
 * inject markup. The sender is stubbed: nothing is sent or written.
 */

vi.mock("server-only", () => ({}));
const sent: { to: string; subject: string; html: string; text: string; replyTo?: string }[] = [];
vi.mock("@/server/email", () => ({
  emailReady: () => true,
  sendEmail: async (_settings: unknown, message: (typeof sent)[number]) => {
    sent.push(message);
    return { ok: true };
  },
}));

const { notifyOrderPlaced, notifyStatusChange, sendPasswordReset } = await import("./emails");

const settings = settingsSchema.parse({
  store: { name: "Driveby", currency: "USD" },
  contact: { email: "owner@example.com" },
});

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: "order-1",
    number: 1001,
    channel: "web",
    status: "received",
    paymentMethod: "cod",
    paymentStatus: "unpaid",
    currency: "USD",
    items: [
      {
        productId: "p1",
        variantId: "v1",
        name: "Keyboard <b>Pro</b>",
        variantLabel: "Linear",
        sku: "",
        imageUrl: "",
        unitPrice: 119,
        quantity: 1,
        lineTotal: 119,
      },
    ],
    subtotal: 119,
    shippingFee: 0,
    total: 114,
    shippingMethod: { id: "delivery", name: "Delivery" },
    customer: { name: "Sam", phone: "+1 202 555 0100", email: "sam@example.com" },
    address: { line1: "1 Main St", city: "Springfield", region: "", postalCode: "12345", country: "US" },
    customerNote: "",
    internalNote: "secret owner note",
    stockReserved: false,
    rewards: { customerId: "c1", pointsRedeemed: 100, discount: 5, pointsToEarn: 114, credited: false },
    events: [],
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
    ...overrides,
  };
}

const links = { origin: "https://shop.example.com", orderUrl: "https://shop.example.com/orders/order-1?key=abc" };

beforeEach(() => {
  sent.length = 0;
});

describe("order emails", () => {
  it("thanks the shopper and tells the owner about a website order", async () => {
    await notifyOrderPlaced(order(), settings, links);
    expect(sent.map((message) => message.to).sort()).toEqual(["owner@example.com", "sam@example.com"]);
    const shopper = sent.find((message) => message.to === "sam@example.com")!;
    expect(shopper.subject).toBe("Thanks for your order #1001");
    expect(shopper.html).toContain(links.orderUrl);
    expect(shopper.html).toContain("$114.00");
    expect(shopper.html).toContain("−$5.00");
    expect(shopper.replyTo).toBe("owner@example.com");
    const owner = sent.find((message) => message.to === "owner@example.com")!;
    expect(owner.html).toContain("https://shop.example.com/admin/orders/order-1");
    expect(owner.replyTo).toBe("sam@example.com");
  });

  it("escapes what shoppers and owners typed, and never includes the private note", async () => {
    await notifyOrderPlaced(order({ customer: { name: "<script>x</script>", phone: "", email: "sam@example.com" } }), settings, links);
    for (const message of sent) {
      expect(message.html).not.toContain("<script>");
      expect(message.html).not.toContain("<b>Pro</b>");
      expect(message.html).not.toContain("secret owner note");
    }
  });

  it("sends nothing for an unsent WhatsApp handoff or a shopper without email", async () => {
    await notifyOrderPlaced(order({ status: "prepared", channel: "whatsapp" }), settings, links);
    await notifyStatusChange(order({ status: "confirmed", customer: { name: "Sam", phone: "1", email: "" } }), "received", settings, links.origin);
    expect(sent.filter((message) => message.to === "sam@example.com")).toEqual([]);
  });

  it("follows the owner's switches", async () => {
    const quiet = settingsSchema.parse({ ...settings, emails: { orderConfirmation: false, statusUpdates: false, notifyOwner: false } });
    await notifyOrderPlaced(order(), quiet, links);
    await notifyStatusChange(order({ status: "confirmed" }), "received", quiet, links.origin);
    expect(sent).toEqual([]);
  });

  it("tells the shopper about each step that matters to them", async () => {
    await notifyStatusChange(order({ status: "confirmed" }), "received", settings, links.origin);
    await notifyStatusChange(order({ status: "fulfilled" }), "confirmed", settings, links.origin);
    await notifyStatusChange(order({ status: "fulfilled", address: null }), "confirmed", settings, links.origin);
    await notifyStatusChange(
      order({ status: "completed", rewards: { customerId: "c1", pointsRedeemed: 0, discount: 0, pointsToEarn: 119, credited: true } }),
      "fulfilled",
      settings,
      links.origin,
    );
    await notifyStatusChange(order({ status: "cancelled" }), "confirmed", settings, links.origin);
    await notifyStatusChange(order({ status: "received" }), "cancelled", settings, links.origin);
    expect(sent.map((message) => message.subject)).toEqual([
      "Your order #1001 is confirmed",
      "Your order #1001 is on its way",
      "You earned 119 reward points",
      "Your order #1001 was cancelled",
    ]);
    expect(sent[3].text).toContain("100 points you used on it went back");
  });

  it("thanks a WhatsApp shopper once the owner has the order", async () => {
    await notifyStatusChange(order({ status: "received", channel: "whatsapp" }), "opened", settings, links.origin);
    expect(sent.map((message) => message.subject)).toEqual(["Thanks for your order #1001"]);
  });
});

describe("password reset email", () => {
  it("carries the link, in the store's language", async () => {
    const french = settingsSchema.parse({ ...settings, store: { ...settings.store, language: "fr" } });
    await sendPasswordReset(french, { to: "sam@example.com", name: "Sam", link: "https://shop.example.com/account/reset?token=t", origin: links.origin });
    expect(sent[0].subject).toBe("Réinitialisez votre mot de passe Driveby");
    expect(sent[0].html).toContain('href="https://shop.example.com/account/reset?token=t"');
    expect(sent[0].html).toContain('lang="fr"');
  });
});
