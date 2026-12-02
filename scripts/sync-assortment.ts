// Assortment allow-list: supabase/seed-data/shop-assortment.json -> table shop_assortment.
// The storefront shows only products of a listed (supplier, brand) pair (view shop_products), so this is the
// switch that shows or hides a brand. The product imports call syncAssortment() at their end, because a
// brand they have just created cannot be in the table yet.
//
//   npx tsx scripts/sync-assortment.ts                                              (local, reads .env.local)
//   set -a; . ./.env.hosted.local; set +a; npx tsx scripts/sync-assortment.ts       (hosted)
//
// The deployed site caches the catalog for hours: after a hosted run, redeploy or wait for the cache.

import { config } from "dotenv";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const FILE = "supabase/seed-data/shop-assortment.json";

export async function syncAssortment(db: SupabaseClient): Promise<void> {
  const { suppliers } = JSON.parse(readFileSync(FILE, "utf8")) as { suppliers: Record<string, string[]> };
  const ids = async (table: string) => {
    const { data, error } = await db.from(table).select("id, slug").limit(10000);
    if (error) throw new Error(`${table}: ${error.message}`);
    return new Map(data.map((r) => [r.slug as string, r.id as string]));
  };
  const [supplierId, brandId] = await Promise.all([ids("suppliers"), ids("brands")]);

  const seen = new Map<string, string>();
  const wanted: { supplier_id: string; brand_id: string }[] = [];
  const missing: string[] = [];
  for (const [supplier, brands] of Object.entries(suppliers)) {
    for (const brand of brands) {
      if (seen.has(brand)) throw new Error(`${FILE}: brand ${brand} is listed under ${seen.get(brand)} and ${supplier}`);
      seen.set(brand, supplier);
      const pair = { supplier_id: supplierId.get(supplier), brand_id: brandId.get(brand) };
      // not imported yet (e.g. CEG before its first import): the pair is added by the import's own sync
      if (pair.supplier_id && pair.brand_id) wanted.push(pair as { supplier_id: string; brand_id: string });
      else missing.push(`${supplier}/${brand}`);
    }
  }

  const current = await db.from("shop_assortment").select("supplier_id, brand_id");
  if (current.error) throw new Error(`shop_assortment: ${current.error.message}`);
  const key = (r: { supplier_id: string; brand_id: string }) => `${r.supplier_id}/${r.brand_id}`;
  const wantedKeys = new Set(wanted.map(key));
  const currentKeys = new Set(current.data.map(key));
  const add = wanted.filter((r) => !currentKeys.has(key(r)));
  const drop = current.data.filter((r) => !wantedKeys.has(key(r)));

  if (add.length) {
    const { error } = await db.from("shop_assortment").insert(add);
    if (error) throw new Error(`shop_assortment insert: ${error.message}`);
  }
  for (const r of drop) {
    const { error } = await db.from("shop_assortment").delete().eq("supplier_id", r.supplier_id).eq("brand_id", r.brand_id);
    if (error) throw new Error(`shop_assortment delete: ${error.message}`);
  }
  console.log(
    `Assortment: ${wanted.length} supplier/brand pairs (${add.length} added, ${drop.length} removed)` +
      (missing.length ? `; not in the database yet: ${missing.join(", ")}` : ""),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  config({ path: ".env.local" });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");
  console.log(`Syncing the assortment into ${url}`);
  syncAssortment(createClient(url, key, { auth: { persistSession: false } })).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
