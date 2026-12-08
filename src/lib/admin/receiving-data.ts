import "server-only";
import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "./auth";

// "Príjem tovaru": supplier orders still on their way to the branch, grouped by supplier, so whoever unpacks a
// delivery finds the matching order lines on a phone. Admin read through RLS ("admin all").

export interface IncomingLine {
  name: string;
  sku: string | null;
  quantity: number;
}

export interface IncomingOrder {
  id: string; // supplier_orders.id
  orderNumber: string;
  customer: string;
  reference: string | null;
  orderedAt: string;
  expectedAt: string | null;
  // other suppliers of the same customer order still missing (the order moves on when this hits 0)
  othersOpen: number;
  lines: IncomingLine[];
}

export interface IncomingSupplier {
  id: string;
  name: string;
  orders: IncomingOrder[];
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function listIncoming(): Promise<IncomingSupplier[]> {
  await requireAdmin();
  const db = await createClient();
  const { data, error } = await db
    .from("supplier_orders")
    .select(
      `id, order_id, supplier_id, reference, ordered_at, expected_at,
       supplier:suppliers(id, name),
       order:orders!inner(order_number, status, company, billing, email,
         items:order_items(name, sku, quantity, supplier_id))`,
    )
    .is("received_at", null)
    .eq("order.status", "ordered_from_supplier")
    .order("ordered_at", { ascending: true });
  if (error) throw new Error(`Incoming goods: ${error.message}`);

  const rows = (data ?? []) as any[];
  const openPerOrder = new Map<string, number>();
  rows.forEach((r) => openPerOrder.set(r.order_id, (openPerOrder.get(r.order_id) ?? 0) + 1));

  const bySupplier = new Map<string, IncomingSupplier>();
  for (const r of rows) {
    const key = r.supplier?.id ?? r.supplier_id;
    const group: IncomingSupplier = bySupplier.get(key) ?? { id: key, name: r.supplier?.name ?? "Dodávateľ", orders: [] };
    group.orders.push({
      id: r.id,
      orderNumber: r.order.order_number,
      customer: r.order.company?.name ?? r.order.billing?.name ?? r.order.email,
      reference: r.reference,
      orderedAt: r.ordered_at,
      expectedAt: r.expected_at,
      othersOpen: (openPerOrder.get(r.order_id) ?? 1) - 1,
      lines: (r.order.items ?? [])
        .filter((i: any) => i.supplier_id === r.supplier_id)
        .map((i: any) => ({ name: i.name, sku: i.sku, quantity: i.quantity })),
    });
    bySupplier.set(key, group);
  }
  return [...bySupplier.values()].sort((a, b) => a.name.localeCompare(b.name, "sk"));
}
/* eslint-enable @typescript-eslint/no-explicit-any */
