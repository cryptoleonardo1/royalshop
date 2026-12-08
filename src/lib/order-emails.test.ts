import { describe, expect, it, vi } from "vitest";
import type { OrderDetail } from "./order-detail";

vi.mock("server-only", () => ({}));
// order-emails imports the catalog (Supabase, cache); the pure content builder needs none of it
vi.mock("./catalog", () => ({ getShopSettings: vi.fn() }));

const order = {
  orderNumber: "OBJ26-00042",
  accessToken: "t",
  email: "nakup@firma.sk",
  totalGrossCents: 61500,
  shippingPriceCents: 1710,
  estimatedDeliveryDate: "2026-12-14",
  paid: false,
  items: [{ name: "Kotúč <Ø 350>", sku: "C-1", quantity: 2, lineGrossCents: 59790 }],
  shipments: [{ carrier: "SPS", trackingNumber: "123", trackingUrl: "https://track.example/123" }],
} as unknown as OrderDetail;
const settings = { companyName: "Royal Stroje s. r. o.", email: "shop@royalstroje.sk", phone: "+421 900 000 000", pickupAddress: "Recká cesta 182, Boldog", pickupHours: "Po–Pi 8:00–16:00" };
const bank = { iban: "SK9611000000002918599669", swift: null, beneficiary: "Royal Stroje s. r. o." };

describe("order e-mails", () => {
  it("puts the payment details in the order e-mail", async () => {
    const { orderEmailContent } = await import("./order-emails");
    const m = orderEmailContent("created", { order, settings, bank, orderUrl: "https://shop/objednavka/x" });
    expect(m.subject).toBe("Objednávka OBJ26-00042: údaje na platbu");
    expect(m.text).toContain("IBAN: SK96 1100 0000 0029 1859 9669");
    expect(m.text).toContain("Variabilný symbol: 2600042");
    expect(m.text).toContain("Suma: 615,00");
    expect(m.html).toContain("Kotúč &lt;Ø 350&gt;");
    expect(m.html).not.toContain("<Ø");
  });

  it("gives the tracking link when shipped and the refund note when a paid order is cancelled", async () => {
    const { orderEmailContent } = await import("./order-emails");
    const shipped = orderEmailContent("shipped", { order, settings, bank, orderUrl: "u" });
    expect(shipped.text).toContain("SPS");
    expect(shipped.html).toContain('href="https://track.example/123"');
    const cancelled = orderEmailContent("cancelled", { order: { ...order, paid: true }, settings, bank, orderUrl: "u" });
    expect(cancelled.text).toContain("vrátime prevodom");
  });
});
