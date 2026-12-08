import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatEur } from "./money";
import { variableSymbol } from "./bank-transfer";
import { adminOrderUrl, esc, notificationsEnabled, notifyTeam } from "./notify";

// Team notifications about orders (Telegram, src/lib/notify.ts). Each message carries what the next step needs:
// a new order its amount and variable symbol (to spot the payment on the account), a paid order the items to
// order grouped by supplier with the supplier's own codes.

export type OrderEvent = "created" | "paid" | "received" | "cancelled";

interface Loaded {
  order_number: string;
  total_gross_cents: number;
  total_net_cents: number;
  payment_method: string;
  shipping_method: string;
  company: { name: string; ico: string } | null;
  billing: { name: string } | null;
  items: { name: string; sku: string | null; quantity: number; supplier: { name: string } | null }[];
}

const HEAD: Record<OrderEvent, string> = {
  created: "🆕 Nová objednávka",
  paid: "💶 Zaplatená, objednať u dodávateľa",
  received: "📦 Tovar je celý na pobočke, zabaliť a odoslať",
  cancelled: "✖️ Zrušená objednávka",
};

export function orderMessage(event: OrderEvent, o: Loaded, link: string): string {
  const customer = o.company ? `${o.company.name} (IČO ${o.company.ico})` : (o.billing?.name ?? "");
  const lines = [
    `<b>${HEAD[event]}: ${esc(o.order_number)}</b>`,
    // company only: no contact person's phone or e-mail in Telegram (personal data outside the EU; the admin has them)
    esc(customer),
    `${formatEur(o.total_net_cents)} bez DPH, ${formatEur(o.total_gross_cents)} s DPH`,
  ];
  if (event === "created" && o.payment_method === "bank_transfer") {
    lines.push(`Prevodom, VS <code>${variableSymbol(o.order_number)}</code>`);
  }
  if (event === "created" || event === "paid") {
    // grouped by supplier, so each supplier order can be placed in one go
    const bySupplier = new Map<string, string[]>();
    for (const i of o.items) {
      const key = i.supplier?.name ?? "bez dodávateľa";
      bySupplier.set(key, [...(bySupplier.get(key) ?? []), `${i.quantity}× ${i.sku ? `<code>${esc(i.sku)}</code> ` : ""}${esc(i.name)}`]);
    }
    for (const [supplier, rows] of bySupplier) lines.push("", `<b>${esc(supplier)}</b>`, ...rows);
  }
  if (event === "received") lines.push(o.shipping_method === "pickup_senec" ? "Osobný odber: dať vedieť zákazníkovi." : "Doručenie na adresu.");
  lines.push("", `<a href="${esc(link)}">Otvoriť v admine</a>`);
  return lines.join("\n");
}

export async function notifyOrder(db: SupabaseClient, orderId: string, event: OrderEvent): Promise<void> {
  if (!notificationsEnabled()) return;
  try {
    const { data, error } = await db
      .from("orders")
      .select(
        "order_number, total_gross_cents, total_net_cents, payment_method, shipping_method, company, billing, items:order_items(name, sku, quantity, supplier:suppliers(name))",
      )
      .eq("id", orderId)
      .maybeSingle();
    if (error || !data) throw new Error(error?.message ?? "order not found");
    const o = data as unknown as Loaded;
    await notifyTeam(orderMessage(event, o, adminOrderUrl(o.order_number)));
  } catch (err) {
    console.error(`Order notification ${event} for ${orderId} failed: ${(err as Error).message}`);
  }
}
