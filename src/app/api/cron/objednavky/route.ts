import { createAdminClient } from "@/lib/supabase/admin";
import { completeDeliveredOrders } from "@/lib/complete-orders";

// Daily order housekeeping (vercel.json crons): closes delivered orders (complete-orders.ts). Vercel sends
// "Authorization: Bearer $CRON_SECRET"; without the secret configured the route refuses to run.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return new Response("CRON_SECRET is not configured", { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Unauthorized", { status: 401 });

  return Response.json(await completeDeliveredOrders(createAdminClient()));
}
