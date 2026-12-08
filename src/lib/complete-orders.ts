import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { transitionOrder } from "./orders";
import { RETURN_DONE, type ReturnStatus } from "./returns";
import { canCompleteOrder } from "./withdrawal";
import type { ContractPlace, ShippingMethod } from "./order-state";

// Daily cron (/api/cron/objednavky): closes delivered orders nothing can happen to any more, so the admin does not
// click "Vybavené" by hand. Same rule as the admin button (canCompleteOrder): a company order at the first run after
// delivery, a consumer order after the withdrawal period plus the post grace, never with an open withdrawal.
// Claims (warranty) stay possible on a closed order.

export async function completeDeliveredOrders(db: SupabaseClient, now = new Date()): Promise<{ completed: string[] }> {
  const { data, error } = await db
    .from("orders")
    .select("id, order_number, status, shipping_method, customer_type, delivered_at, withdrawal_deadline, contract_place, returns(status)")
    .eq("status", "delivered");
  if (error) throw new Error(`Delivered orders: load failed: ${error.message}`);

  const completed: string[] = [];
  for (const o of data ?? []) {
    const withdrawalPending = ((o.returns ?? []) as { status: ReturnStatus }[]).some((r) => !RETURN_DONE.includes(r.status));
    const order = {
      customer_type: o.customer_type as "person" | "company",
      status: "delivered" as const,
      delivered_at: o.delivered_at as string | null,
      withdrawal_deadline: o.withdrawal_deadline as string | null,
      contract_place: o.contract_place as ContractPlace,
      withdrawalPending,
    };
    if (!canCompleteOrder(order, now)) continue;
    const moved = await transitionOrder(
      db,
      { id: o.id, status: "delivered", shipping_method: o.shipping_method as ShippingMethod },
      "completed",
      { note: "Uzavreté automaticky po doručení." },
    );
    if (moved) completed.push(o.order_number);
  }
  return { completed };
}
