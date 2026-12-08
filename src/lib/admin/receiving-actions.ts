"use server";

import { refresh } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "./auth";
import { loadOrder, runOrderSteps } from "./order-steps";

export type ReceiveState = { ok?: boolean; message?: string } | undefined;

// One supplier's goods for one order arrived ("Príjem tovaru"). When it was the last supplier the order was
// waiting for, the order moves to "Prijaté na pobočke" by itself (Telegram to the team: pack and dispatch).
export async function receiveSupplierOrder(_prev: ReceiveState, form: FormData): Promise<ReceiveState> {
  const admin = await requireAdmin();
  const db = createAdminClient();
  const id = String(form.get("supplierOrderId") ?? "");

  const { data: marked, error } = await db
    .from("supplier_orders")
    .update({ received_at: new Date().toISOString() })
    .eq("id", id)
    .is("received_at", null)
    .select("order_id")
    .maybeSingle();
  if (error) return { message: `Nepodarilo sa uložiť: ${error.message}` };
  if (!marked) {
    refresh();
    return { message: "Tento tovar už niekto prijal." };
  }

  const { count, error: countError } = await db
    .from("supplier_orders")
    .select("id", { count: "exact", head: true })
    .eq("order_id", marked.order_id)
    .is("received_at", null);
  if (countError) return { message: `Prijaté, no stav objednávky sa nepodarilo overiť: ${countError.message}` };
  if ((count ?? 0) > 0) {
    refresh();
    return { ok: true, message: `Prijaté. Objednávka ešte čaká na tovar od ${count === 1 ? "1 dodávateľa" : `${count} dodávateľov`}.` };
  }

  const order = await loadOrder(db, marked.order_id);
  if (!order || order.status !== "ordered_from_supplier") {
    refresh();
    return { ok: true, message: "Prijaté." };
  }
  const note = new FormData();
  note.set("note", "Všetok tovar prijatý (Príjem tovaru).");
  const result = await runOrderSteps(db, admin.id, order, "received_at_branch", note);
  refresh();
  return result.ok
    ? { ok: true, message: [`Objednávka ${order.order_number} je celá na pobočke.`, result.message].filter(Boolean).join(" ") }
    : { message: `Prijaté, no objednávka sa neposunula: ${result.message}` };
}
