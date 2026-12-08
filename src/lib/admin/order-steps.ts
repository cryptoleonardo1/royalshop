import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { ORDER_STATUS_LABELS, stepPath, type ContractPlace, type OrderStatus, type ShippingMethod } from "@/lib/order-state";
import { transitionOrder } from "@/lib/orders";
import { isDemoPayments, stripe } from "@/lib/stripe";
import { canCompleteOrder, withdrawalDeadline } from "@/lib/withdrawal";
import { bratislavaDay, bratislavaMidnight } from "@/lib/sk-calendar";
import { issueOrderInvoice } from "@/lib/invoices/issue";
import { notifyOrder } from "@/lib/order-notify";
import { sendOrderEmail, type OrderEmailKind } from "@/lib/order-emails";
import { trackingUrlFor } from "@/lib/carriers";

// The order step engine behind the admin actions (order detail, Príjem tovaru). NOT a "use server" module: its
// exports must never become callable endpoints, the callers authorize first (requireAdmin) and pass the admin id.
// Status changes only through transitionOrder (order-state rules + status history); one click may run several
// transitions (stepPath: pass-through steps "confirmed" and "tested"), each with its own side effects.

export type Db = ReturnType<typeof createAdminClient>;
export type StepResult = { ok?: boolean; message?: string };

export const STALE = "Objednávku medzitým zmenil niekto iný. Obnovte stránku.";

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

export interface LoadedOrder {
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

export async function loadOrder(db: Db, id: string): Promise<LoadedOrder | null> {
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

const CUSTOMER_EMAIL: Partial<Record<OrderStatus, OrderEmailKind>> = {
  paid: "paid",
  confirmed: "confirmed",
  shipped: "shipped",
  out_for_delivery: "own_delivery",
  ready_for_pickup: "ready_for_pickup",
};

// History note of a step the admin did not click itself.
const PASS_NOTE: Partial<Record<OrderStatus, string>> = {
  confirmed: "Potvrdené spolu s objednaním u dodávateľa.",
  tested: "Skontrolované a zabalené pri odoslaní.",
};

export function invoiceMessage(
  r: Awaited<ReturnType<typeof issueOrderInvoice>> | null,
  retry = "Vystavte ju tlačidlom v paneli Doklady.",
): string | undefined {
  if (!r) return undefined;
  if (!r.ok) return `${r.message} ${retry}`;
  return r.pdf ? `Doklad ${r.number} vystavený.` : `Doklad ${r.number} vystavený, PDF chýba: ${r.message}`;
}

// Runs the step(s) from the order's current status to `to`. Everything the form must supply is checked before
// the first transition, so a combined click either starts cleanly or changes nothing.
export async function runOrderSteps(
  db: Db,
  adminId: string,
  order: LoadedOrder,
  to: OrderStatus,
  form: FormData,
): Promise<StepResult> {
  const path = to === "cancelled" ? null : stepPath(order.status, to, order.shipping_method);
  if (!path) {
    return { message: `Zo stavu „${ORDER_STATUS_LABELS[order.status]}“ sa nedá prejsť na „${ORDER_STATUS_LABELS[to] ?? to}“.` };
  }
  const now = new Date();
  if (path.includes("shipped") && !text(form, "carrier")) return { message: "Zadajte dopravcu." };
  let deliveredAt: Date | undefined;
  if (path.includes("delivered")) {
    // <input type="date">: the Bratislava day of delivery; today means "now", an earlier day noon local time
    const raw = text(form, "deliveredAt");
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (raw && !m) return { message: "Neplatný dátum doručenia." };
    const today = bratislavaDay(now);
    const day = m ? { y: +m[1], m: +m[2], d: +m[3] } : today;
    const isToday = day.y === today.y && day.m === today.m && day.d === today.d;
    deliveredAt = isToday ? now : new Date(bratislavaMidnight(day).getTime() + 12 * 3_600_000);
    if (deliveredAt.getTime() > now.getTime()) return { message: "Dátum doručenia nemôže byť v budúcnosti." };
  }
  if (path.includes("completed") && !canCompleteOrder(order, now)) {
    return { message: "Spotrebiteľovi ešte plynie lehota na odstúpenie (vrátane rezervy na poštu)." };
  }

  const messages: string[] = [];
  let current = order;
  for (const step of path) {
    const last = step === to;
    const patch: Record<string, unknown> = {};
    if (step === "delivered" && deliveredAt) {
      patch.delivered_at = deliveredAt.toISOString();
      patch.withdrawal_deadline =
        order.customer_type === "person" && order.contract_place === "distance"
          ? withdrawalDeadline(deliveredAt).toISOString()
          : null;
    }
    if (step === "paid") {
      // paid outside Stripe: in the shop (cash, card terminal) or by bank transfer
      const sale = await recordManualPayment(db, current, form);
      if (typeof sale === "string") return { message: sale };
      Object.assign(patch, sale);
    }
    if (step === "confirmed") {
      const captured = await captureHeldPayments(db, current);
      if (captured !== true) return stopped(captured, messages, current, order);
      patch.payment_status = "paid";
    }

    const note = last ? text(form, "note") || undefined : PASS_NOTE[step];
    const moved = await transitionOrder(db, current, step, { note, changedBy: adminId, patch });
    if (!moved) return stopped(STALE, messages, current, order);
    current = { ...current, status: step };

    // Side records of the step (best effort: the status change itself is already saved).
    const side = await recordStepDetails(db, current, step, form, patch.delivered_at as string | undefined);
    if (side) messages.push(side);
    // Confirmed = the contract stands and the order is paid in full: the invoice goes out now (docs/04 §7.4).
    if (step === "confirmed") {
      const inv = invoiceMessage(await issueOrderInvoice(db, order.id));
      if (inv) messages.push(inv);
    }
    if (step === "paid") await notifyOrder(db, order.id, "paid");
    if (step === "received_at_branch") await notifyOrder(db, order.id, "received");
    // customer e-mail for the steps the customer needs to know about (best effort, logged in notifications_log)
    const mail = CUSTOMER_EMAIL[step];
    if (mail) await sendOrderEmail(db, order.id, mail);
  }
  return messages.length ? { ok: true, message: messages.join(" ") } : { ok: true };
}

// A combined click that stopped half way: say what was saved, so nobody repeats the first step by hand.
function stopped(reason: string, messages: string[], current: LoadedOrder, start: LoadedOrder): StepResult {
  const head = current === start ? "" : `Krok „${ORDER_STATUS_LABELS[current.status]}“ je uložený, ďalší sa nepodaril: `;
  return { message: [head + reason, ...messages].join(" ") };
}

const MANUAL_PROVIDERS = ["cash", "card_terminal", "bank_transfer"] as const;

// A reservation (or an unpaid order) paid outside Stripe. "onPremises" = the customer signed and paid in our
// shop: not a distance contract (§ 14 ods. 1 ZOS), so no statutory withdrawal (docs/08). Open Stripe sessions
// are expired first so the customer cannot pay twice.
async function recordManualPayment(db: Db, order: LoadedOrder, form: FormData): Promise<Record<string, unknown> | string> {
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
async function captureHeldPayments(db: Db, order: LoadedOrder): Promise<true | string> {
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
  db: Db,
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
    // one supplier order per supplier of the items, each with its own reference ("reference:<supplier id>");
    // suppliers that already have one (ordered before) are left alone
    const [{ data: items }, { data: existing }] = await Promise.all([
      db.from("order_items").select("supplier_id").eq("order_id", order.id),
      db.from("supplier_orders").select("supplier_id").eq("order_id", order.id),
    ]);
    const done = new Set((existing ?? []).map((s) => s.supplier_id));
    const suppliers = [...new Set((items ?? []).map((i) => i.supplier_id).filter(Boolean))].filter((s) => !done.has(s)) as string[];
    if (suppliers.length === 0) return undefined;
    const expected = text(form, "expectedAt") || null;
    const { error } = await db.from("supplier_orders").insert(
      suppliers.map((supplier_id) => ({
        order_id: order.id,
        supplier_id,
        reference: text(form, `reference:${supplier_id}`) || text(form, "reference") || null,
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
    const carrier = to === "shipped" ? text(form, "carrier") : "Royal Stroje (vlastný rozvoz)";
    const number = text(form, "trackingNumber");
    const { error } = await db.from("shipments").insert({
      order_id: order.id,
      carrier,
      tracking_number: number || null,
      tracking_url: text(form, "trackingUrl") || (number ? trackingUrlFor(carrier, number) : null),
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
