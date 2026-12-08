"use server";

import { refresh } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { canTransition, ORDER_STATUS_LABELS, type ContractPlace, type OrderStatus, type ShippingMethod } from "@/lib/order-state";
import { transitionOrder } from "@/lib/orders";
import { isDemoPayments, stripe } from "@/lib/stripe";
import { refundCaptured } from "./refunds";
import { canCompleteOrder, withdrawalDeadline } from "@/lib/withdrawal";
import { bratislavaDay, bratislavaMidnight } from "@/lib/sk-calendar";
import { requireAdmin } from "./auth";
import { ensureInvoicePdf, issueCreditNote, issueOrderInvoice } from "@/lib/invoices/issue";
import { notifyOrder } from "@/lib/order-notify";
import { sendOrderEmail, type OrderEmailKind } from "@/lib/order-emails";

// Admin order writes. Each action authorizes itself, then writes with the service role; status changes
// only through transitionOrder (order-state rules + status history).

export type ActionState = { ok?: boolean; message?: string } | undefined;

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

interface LoadedOrder {
  id: string;
  order_number: string;
  status: OrderStatus;
  shipping_method: ShippingMethod;
  customer_type: "person" | "company";
  payment_status: string;
  delivered_at: string | null;
  withdrawal_deadline: string | null;
  contract_place: ContractPlace;
  total_gross_cents: number;
}

async function loadOrder(db: ReturnType<typeof createAdminClient>, id: string): Promise<LoadedOrder | null> {
  const { data, error } = await db
    .from("orders")
    .select(
      "id, order_number, status, shipping_method, customer_type, payment_status, delivered_at, withdrawal_deadline, contract_place, total_gross_cents",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Order ${id}: load failed: ${error.message}`);
  return data as LoadedOrder | null;
}

const STALE = "Objednávku medzitým zmenil niekto iný. Obnovte stránku.";

export async function advanceOrder(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const db = createAdminClient();
  const order = await loadOrder(db, text(form, "orderId"));
  if (!order) return { message: "Objednávka neexistuje." };
  const to = text(form, "to") as OrderStatus;
  if (text(form, "from") !== order.status) return { message: STALE };
  if (to === "cancelled" || !canTransition(order.status, to, order.shipping_method)) {
    return { message: `Zo stavu „${ORDER_STATUS_LABELS[order.status]}“ sa nedá prejsť na „${ORDER_STATUS_LABELS[to] ?? to}“.` };
  }

  const note = text(form, "note") || undefined;
  const patch: Record<string, unknown> = {};
  const now = new Date();

  if (to === "delivered") {
    // <input type="date">: the Bratislava day of delivery; today means "now", an earlier day noon local time
    const raw = text(form, "deliveredAt");
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (raw && !m) return { message: "Neplatný dátum doručenia." };
    const today = bratislavaDay(now);
    const day = m ? { y: +m[1], m: +m[2], d: +m[3] } : today;
    const isToday = day.y === today.y && day.m === today.m && day.d === today.d;
    const deliveredAt = isToday ? now : new Date(bratislavaMidnight(day).getTime() + 12 * 3_600_000);
    if (deliveredAt.getTime() > now.getTime()) return { message: "Dátum doručenia nemôže byť v budúcnosti." };
    patch.delivered_at = deliveredAt.toISOString();
    patch.withdrawal_deadline =
      order.customer_type === "person" && order.contract_place === "distance"
        ? withdrawalDeadline(deliveredAt).toISOString()
        : null;
  }
  if (to === "completed" && !canCompleteOrder(order, now)) {
    return { message: "Spotrebiteľovi ešte plynie lehota na odstúpenie (vrátane rezervy na poštu)." };
  }
  if (to === "shipped" && !text(form, "carrier")) return { message: "Zadajte dopravcu." };
  if (to === "paid") {
    // paid outside Stripe: in the shop (cash, card terminal) or by bank transfer
    const sale = await recordManualPayment(db, order, form);
    if (typeof sale === "string") return { message: sale };
    Object.assign(patch, sale);
  }
  if (to === "confirmed") {
    const captured = await captureHeldPayments(db, order);
    if (captured !== true) return { message: captured };
    patch.payment_status = "paid";
  }

  const moved = await transitionOrder(db, order, to, { note, changedBy: admin.id, patch });
  if (!moved) return { message: STALE };

  // Side records of the step (best effort: the status change itself is already saved).
  const side = await recordStepDetails(db, order, to, form, patch.delivered_at as string | undefined);
  // Confirmed = the contract stands and the order is paid in full: the invoice goes out now (docs/04 §7.4).
  const invoice = to === "confirmed" ? invoiceMessage(await issueOrderInvoice(db, order.id)) : undefined;
  if (to === "paid") await notifyOrder(db, order.id, "paid");
  if (to === "received_at_branch") await notifyOrder(db, order.id, "received");
  // customer e-mail for the steps the customer needs to know about (best effort, logged in notifications_log)
  const mail = CUSTOMER_EMAIL[to];
  if (mail) await sendOrderEmail(db, order.id, mail);
  refresh();
  const message = [side, invoice].filter(Boolean).join(" ");
  return message ? { ok: true, message } : { ok: true };
}

const CUSTOMER_EMAIL: Partial<Record<OrderStatus, OrderEmailKind>> = {
  paid: "paid",
  confirmed: "confirmed",
  shipped: "shipped",
  out_for_delivery: "own_delivery",
  ready_for_pickup: "ready_for_pickup",
};

function invoiceMessage(
  r: Awaited<ReturnType<typeof issueOrderInvoice>> | null,
  retry = "Vystavte ju tlačidlom v paneli Doklady.",
): string | undefined {
  if (!r) return undefined;
  if (!r.ok) return `${r.message} ${retry}`;
  return r.pdf ? `Doklad ${r.number} vystavený.` : `Doklad ${r.number} vystavený, PDF chýba: ${r.message}`;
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

const MANUAL_PROVIDERS = ["cash", "card_terminal", "bank_transfer"] as const;

// A reservation (or an unpaid order) paid outside Stripe. "onPremises" = the customer signed and paid in our
// shop: not a distance contract (§ 14 ods. 1 ZOS), so no statutory withdrawal (docs/08). Open Stripe sessions
// are expired first so the customer cannot pay twice.
async function recordManualPayment(
  db: ReturnType<typeof createAdminClient>,
  order: LoadedOrder,
  form: FormData,
): Promise<Record<string, unknown> | string> {
  const provider = text(form, "provider") as (typeof MANUAL_PROVIDERS)[number];
  if (!MANUAL_PROVIDERS.includes(provider)) return "Vyberte spôsob platby.";
  const onPremises = form.get("onPremises") === "on";
  if (onPremises && order.customer_type !== "person") return "Predaj na predajni sa eviduje len pri spotrebiteľovi.";
  // machine not in stock: the handover date agreed in the shop goes onto the printed contract
  const handover = text(form, "handoverDate");
  if (handover && !/^\d{4}-\d{2}-\d{2}$/.test(handover)) return "Neplatný termín odovzdania.";

  const { data: open, error } = await db
    .from("payments")
    .select("id, stripe_checkout_session_id")
    .eq("order_id", order.id)
    .eq("status", "pending");
  if (error) return `Platby sa nepodarilo načítať: ${error.message}`;
  for (const p of open ?? []) {
    if (stripe && p.stripe_checkout_session_id?.startsWith("cs_")) {
      try {
        await stripe.checkout.sessions.expire(p.stripe_checkout_session_id);
      } catch {
        // already expired, or completed: then the order is paid and the transition below backs off
      }
    }
    await db.from("payments").update({ status: "cancelled" }).eq("id", p.id).eq("status", "pending");
  }

  // the payments row itself is written after the transition (recordStepDetails)
  return {
    payment_status: "paid",
    ...(onPremises ? { contract_place: "on_premises" } : {}),
    ...(handover ? { estimated_delivery_date: handover } : {}),
  };
}

// The amount of a card order is held on the card at checkout (manual capture, B2B MVP of 2026-12-02; orders
// between 2026-10-23 and then were charged at checkout and pass straight through). Confirming the order
// charges the hold. A hold lapses after about 7 days: confirm sooner.
async function captureHeldPayments(db: ReturnType<typeof createAdminClient>, order: LoadedOrder): Promise<true | string> {
  const { data: held, error } = await db
    .from("payments")
    .select("id, stripe_payment_intent_id")
    .eq("order_id", order.id)
    .eq("status", "authorized");
  if (error) return `Platby sa nepodarilo načítať: ${error.message}`;
  for (const p of held ?? []) {
    if (p.stripe_payment_intent_id?.startsWith("pi_") && stripe) {
      try {
        await stripe.paymentIntents.capture(p.stripe_payment_intent_id, {}, { idempotencyKey: `order-capture-${p.id}` });
      } catch (err) {
        return `Zablokovanú platbu sa nepodarilo stiahnuť (blokácia mohla vypršať po 7 dňoch): ${(err as Error).message}`;
      }
    } else if (!isDemoPayments) {
      return "Zablokovanú platbu nemožno stiahnuť automaticky. Riešte ručne v Stripe.";
    }
    const upd = await db
      .from("payments")
      .update({ status: "captured", captured_at: new Date().toISOString() })
      .eq("id", p.id);
    if (upd.error) return `Platba je stiahnutá, no nepodarilo sa ju uložiť: ${upd.error.message}`;
  }
  return true;
}

async function recordStepDetails(
  db: ReturnType<typeof createAdminClient>,
  order: LoadedOrder,
  to: OrderStatus,
  form: FormData,
  deliveredAt: string | undefined,
): Promise<string | undefined> {
  const fail = (what: string, err: { message: string } | null) =>
    err ? `Stav je uložený, ale ${what} sa nepodarilo uložiť: ${err.message}` : undefined;

  if (to === "paid") {
    const { error } = await db.from("payments").insert({
      order_id: order.id,
      provider: text(form, "provider"),
      amount_cents: order.total_gross_cents,
      status: "captured",
      captured_at: new Date().toISOString(),
    });
    return fail("platbu", error);
  }
  if (to === "ordered_from_supplier") {
    const { data: items } = await db.from("order_items").select("supplier_id").eq("order_id", order.id);
    const suppliers = [...new Set((items ?? []).map((i) => i.supplier_id).filter(Boolean))] as string[];
    if (suppliers.length === 0) return undefined;
    const expected = text(form, "expectedAt") || null;
    const { error } = await db.from("supplier_orders").insert(
      suppliers.map((supplier_id) => ({
        order_id: order.id,
        supplier_id,
        reference: text(form, "reference") || null,
        expected_at: expected,
      })),
    );
    return fail("objednávku u dodávateľa", error);
  }
  if (to === "received_at_branch") {
    const { error } = await db
      .from("supplier_orders")
      .update({ received_at: new Date().toISOString() })
      .eq("order_id", order.id)
      .is("received_at", null);
    return fail("prijatie od dodávateľa", error);
  }
  if (to === "shipped" || to === "out_for_delivery") {
    const { error } = await db.from("shipments").insert({
      order_id: order.id,
      carrier: to === "shipped" ? text(form, "carrier") : "Royal Stroje (vlastný rozvoz)",
      tracking_number: text(form, "trackingNumber") || null,
      tracking_url: text(form, "trackingUrl") || null,
    });
    return fail("zásielku", error);
  }
  if (to === "delivered" && deliveredAt) {
    const { error } = await db
      .from("shipments")
      .update({ delivered_at: deliveredAt })
      .eq("order_id", order.id)
      .is("delivered_at", null);
    return fail("doručenie zásielky", error);
  }
  return undefined;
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
