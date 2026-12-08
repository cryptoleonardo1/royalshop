import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("team notification text", () => {
  it("lists a new transfer order with its variable symbol, grouped by supplier", async () => {
    const { orderMessage } = await import("./order-notify");
    const text = orderMessage(
      "created",
      {
        order_number: "OBJ26-00042",
        total_gross_cents: 61500,
        total_net_cents: 50000,
        payment_method: "bank_transfer",
        shipping_method: "courier",
        company: { name: "Stavby <&> s. r. o.", ico: "12345678" },
        billing: null,
        items: [
          { name: "Kotúč", sku: "C-1", quantity: 2, supplier: { name: "CEG" } },
          { name: "Kľúč", sku: "A-9", quantity: 1, supplier: { name: "AG náradie" } },
          { name: "Vrták", sku: "C-2", quantity: 1, supplier: { name: "CEG" } },
        ],
      },
      "https://admin.example/admin/objednavky/OBJ26-00042",
    );
    expect(text).toContain("OBJ26-00042");
    expect(text).not.toContain("+421");
    expect(text).toContain("VS <code>2600042</code>");
    expect(text).toContain("Stavby &lt;&amp;&gt; s. r. o.");
    // both CEG lines under one heading
    expect(text.indexOf("<b>CEG</b>")).toBeLessThan(text.indexOf("C-2"));
    expect(text.match(/<b>CEG<\/b>/g)).toHaveLength(1);
  });
});
