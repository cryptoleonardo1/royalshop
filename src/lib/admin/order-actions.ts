"use server";

import { refresh } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { canTransition, type OrderStatus } from "@/lib/order-state";
import { transitionOrder } from "@/lib/orders";
import { stripe } from "@/lib/stripe";
import { refundCaptured } from "./refunds";
import { requireAdmin } from "./auth";
import { ensureInvoicePdf, issueCreditNote, issueOrderInvoice } from "@/lib/invoices/issue";
import { notifyOrder } from "@/lib/order-notify";
import { sendOrderEmail } from "@/lib/order-emails";
import { invoiceMessage, loadOrder, runOrderSteps, STALE } from "./order-steps";

// Admin order writes. Each action authorizes itself, then writes with the service role; the step logic lives
// in order-steps.ts (not a server action module, so its helpers are never callable from the browser).

export type ActionState = { ok?: boolean; message?: string } | undefined;

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

// One click in "Ďalší krok": may run a pass-through step on the way (paid -> confirmed -> ordered_from_supplier,
// received_at_branch -> tested -> dispatch).
export async function advanceOrder(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const db = createAdminClient();
  const order = await loadOrder(db, text(form, "orderId"));
  if (!order) return { message: "Objednávka neexistuje." };
  if (text(form, "from") !== order.status) return { message: STALE };
  const result = await runOrderSteps(db, admin.id, order, text(form, "to") as OrderStatus, form);
  refresh();
  return result;
}

// Invoice by hand: when the automatic one at "Potvrdená" failed, or for an order confirmed before invoices.
export async function issueInvoiceNow(_prev: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin();
  const db = createAdminClient();
  const order = await loadOrder(db, text(form, "orderId"));
  if (!order) return { message: "Objednávka neexistuje." };
  if (["reserved", "pending_payment", "cancelled"].includes(order.status)) {
    return { message: "Faktúra sa vystavuje až k zaplatenej objednávke." };
  }
  const r = await issueOrderInvoice(db, order.id);
  refresh();
  return r.ok ? { ok: true, message: invoiceMessage(r) } : { message: r.message };
}

export async function renderInvoicePdfAgain(_prev: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin();
  const r = await ensureInvoicePdf(createAdminClient(), text(form, "invoiceId"));
  refresh();
  return r === true ? { ok: true, message: "PDF je pripravené." } : { message: r };
}

// Cancel before the goods arrived (state machine allows it up to "ordered_from_supplier"). A paid order is
// refunded in full, shipping included (VOP: within 2 working days); an open Stripe session is expired.
export async function cancelOrder(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const db = createAdminClient();
  const order = await loadOrder(db, text(form, "orderId"));
  if (!order) return { message: "Objednávka neexistuje." };
  if (text(form, "from") !== order.status) return { message: STALE };
  if (!canTransition(order.status, "cancelled", order.shipping_method)) {
    return { message: "V tomto stave sa objednávka už nedá zrušiť. Ide o odstúpenie alebo reklamáciu." };
  }
  const reason = text(form, "reason");
  if (!reason) return { message: "Uveďte dôvod zrušenia." };
  if (form.get("confirm") !== "on") return { message: "Potvrďte, že rozumiete dôsledkom zrušenia." };

  const { data: payments, error } = await db
    .from("payments")
    .select("id, status, stripe_checkout_session_id, stripe_payment_intent_id")
    .eq("order_id", order.id)
    .in("status", ["pending", "authorized"]);
  if (error) return { message: `Platby sa nepodarilo načítať: ${error.message}` };

  // open checkout sessions and legacy holds first, then refund what was charged
  for (const p of payments ?? []) {
    if (p.status === "pending" && stripe && p.stripe_checkout_session_id?.startsWith("cs_")) {
      try {
        await stripe.checkout.sessions.expire(p.stripe_checkout_session_id);
      } catch {
        // already expired or completed: the webhook reconciles a late completion
      }
      await db.from("payments").update({ status: "cancelled" }).eq("id", p.id).eq("status", "pending");
      continue;
    }
    // a hold (manual capture): release it, nothing was charged
    if (p.status === "authorized") {
      if (p.stripe_payment_intent_id?.startsWith("pi_") && stripe) {
        try {
          await stripe.paymentIntents.cancel(p.stripe_payment_intent_id, { cancellation_reason: "requested_by_customer" });
        } catch (err) {
          // an expired hold is already released by Stripe
          if (!/canceled|expired/i.test((err as Error).message)) {
            return { message: `Blokáciu v Stripe sa nepodarilo uvoľniť: ${(err as Error).message}` };
          }
        }
      }
      await db.from("payments").update({ status: "cancelled" }).eq("id", p.id);
    }
  }

  const refund = await refundCaptured(db, order, null, { keyPrefix: "order-cancel", metadata: { cancelled_by: admin.email } });
  if (!refund.ok) return { message: refund.message };
  const refundedCents = refund.refundedCents;

  const moved = await transitionOrder(db, order, "cancelled", {
    note: `Zrušené: ${reason}${refundedCents > 0 ? ` (vrátené ${(refundedCents / 100).toFixed(2)} €)` : ""}`,
    changedBy: admin.id,
    patch: { payment_status: refundedCents > 0 || order.payment_status === "paid" ? "refunded" : "cancelled" },
  });
  if (!moved) return { message: STALE };
  await Promise.all([notifyOrder(db, order.id, "cancelled"), sendOrderEmail(db, order.id, "cancelled")]);
  // an issued invoice is corrected by a credit note for what went back (none issued: nothing to correct)
  const credit = invoiceMessage(
    await issueCreditNote(db, order.id, refundedCents, `Zrušenie objednávky ${order.order_number}`),
    "Dobropis nevznikol, vystavte ho v účtovníctve a dajte vedieť vývoju.",
  );
  refresh();
  return credit ? { ok: true, message: credit } : { ok: true };
}

export async function saveAdminNote(_prev: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin();
  const db = createAdminClient();
  const { error } = await db
    .from("orders")
    .update({ admin_note: text(form, "adminNote") || null })
    .eq("id", text(form, "orderId"));
  if (error) return { message: `Poznámku sa nepodarilo uložiť: ${error.message}` };
  refresh();
  return { ok: true, message: "Uložené." };
}
