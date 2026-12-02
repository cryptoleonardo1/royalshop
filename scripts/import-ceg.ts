// CEG range: supabase/seed-data/ceg.json -> database, photos -> Storage bucket "product-images".
// The JSON and the photos come from scripts/ceg-catalog.py (the wholesaler's XML feed).
//
//   npx tsx scripts/import-ceg.ts                                              (local, reads .env.local)
//   set -a; . ./.env.hosted.local; set +a; npx tsx scripts/import-ceg.ts       (hosted)
//
// Safe to re-run: products are matched by CEG's item code (products.sku), their specs and photos are replaced,
// prices are updated, and products that left ceg.json are archived. ceg.json holds the allowed brands only
// (shop-assortment.json). The feed has no stock, so every product is sold on order (in_stock = null, listed).
// Selling price = feed price + markup + VAT (src/lib/ceg-feed.ts). Purchase prices (product_costs, admin only) =
// list price less our discount; the discount is read from the git-ignored docs/cenniky/data/ceg-naklady.json
// ({ "discount_pct": 12 }, never in this public repo). Without the file the list price is booked as the cost.

import { config } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { CEG_SUPPLIER, CEG_VAT_RATE, cegCostCents, cegGrossCents } from "../src/lib/ceg-feed";
import { syncAssortment } from "./sync-assortment";

config({ path: ".env.local" });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");

const db = createClient(url, key, { auth: { persistSession: false } });

const BUCKET = "product-images";
const FOLDER = "ceg";
const PHOTO_DIR = "originals/ceg/img";
const SOURCE = "supabase/seed-data/ceg.json";
const COSTS = "docs/cenniky/data/ceg-naklady.json";
const CHUNK = 100;

const SUPPLIER = {
  slug: CEG_SUPPLIER,
  name: "CEG s.r.o.",
  country: "SK",
  // not confirmed by CEG yet
  lead_time_days_min: 2,
  lead_time_days_max: 5,
  is_eu_import: false,
  note: "Veľkoobchod (Zlaté Moravce), XML feed bez skladu. Predajná cena = cenníková cena z feedu bez DPH + 25 % + DPH.",
};

const SAFETY_INFO =
  "Pred použitím si prečítajte návod na použitie a bezpečnostné pokyny výrobcu. Používajte ochranné pomôcky podľa druhu práce.";

interface CegProduct {
  code: string;
  ean: string | null;
  name: string;
  brand_slug: string;
  category_slug: string;
  price_net_eur: number;
  weight_kg: number | null;
  short_description: string;
  description: string | null;
  specs: { key: string; label: string; value: string; unit: string | null; is_filterable: boolean }[];
  images: string[];
}

interface CegJson {
  feed: string;
  brands: { slug: string; name: string }[];
  categories: { slug: string; name: string; parent_slug: string | null }[];
  products: CegProduct[];
}

function must<T>(res: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data as NonNullable<T>;
}

const chunks = <T>(list: T[], size = CHUNK): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

async function idsBySlug(table: string): Promise<Record<string, string>> {
  const rows = must(await db.from(table).select("id, slug").limit(5000), table);
  return Object.fromEntries(rows.map((r) => [r.slug, r.id]));
}

// Categories that exist (the machine catalogue, the AG sections) keep their name, place and order; only the
// missing ones are added, after the existing ones of the same parent.
async function addCategories(categories: CegJson["categories"]): Promise<Record<string, string>> {
  const ids = await idsBySlug("categories");
  const pending = categories.filter((c) => !ids[c.slug]);
  let added = 0;
  while (pending.length) {
    const ready = pending.filter((c) => !c.parent_slug || ids[c.parent_slug]);
    if (!ready.length) throw new Error("Category parents unresolved: " + pending.map((c) => c.slug).join(", "));
    const rows = must(
      await db
        .from("categories")
        .insert(ready.map((c) => ({ slug: c.slug, name: c.name, parent_id: c.parent_slug ? ids[c.parent_slug] : null, sort_order: 50 })))
        .select("id, slug"),
      "categories",
    );
    rows.forEach((r) => (ids[r.slug] = r.id));
    added += rows.length;
    ready.forEach((c) => pending.splice(pending.indexOf(c), 1));
  }
  console.log(`Categories: ${added} added, ${categories.length - added} already there`);
  return ids;
}

async function uploadPhotos(paths: string[]) {
  const existing = new Set<string>();
  for (let offset = 0; ; offset += 1000) {
    const page = must(await db.storage.from(BUCKET).list(FOLDER, { limit: 1000, offset }), "list photos");
    page.forEach((o) => existing.add(`${FOLDER}/${o.name}`));
    if (page.length < 1000) break;
  }
  const todo = paths.filter((p) => !existing.has(p));
  let done = 0;
  for (const batch of chunks(todo, 8)) {
    await Promise.all(
      batch.map(async (path) => {
        const file = `${PHOTO_DIR}/${path.slice(FOLDER.length + 1)}`;
        if (!existsSync(file)) throw new Error(`Photo missing on disk: ${file} (run scripts/ceg-catalog.py)`);
        // The hosted Storage API now and then answers "Too many connections": wait and try again. upsert, because
        // a failed attempt may have stored the file anyway.
        const body = readFileSync(file);
        for (let attempt = 1; ; attempt++) {
          const res = await db.storage
            .from(BUCKET)
            .upload(path, body, { contentType: "image/webp", cacheControl: "31536000", upsert: true });
          if (!res.error) break;
          if (attempt === 6) must(res, `upload ${path}`);
          await new Promise((r) => setTimeout(r, attempt * 3000));
        }
      }),
    );
    done += batch.length;
    if (done % 400 < 8) console.log(`  photos ${done}/${todo.length}`);
  }
  console.log(`Photos: ${todo.length} uploaded, ${paths.length - todo.length} already in the bucket`);
}

async function main() {
  if (!existsSync(SOURCE)) throw new Error(`${SOURCE} is missing: run scripts/ceg-catalog.py`);
  const feed: CegJson = JSON.parse(readFileSync(SOURCE, "utf8"));
  const products = feed.products;
  console.log(`Importing ${products.length} CEG products (${feed.feed}) into ${url}`);

  const supplierId = must(await db.from("suppliers").upsert(SUPPLIER, { onConflict: "slug" }).select("id").single(), "supplier").id;
  // Brands that exist keep their name and manufacturer details (GPSR); the feed gives only a name.
  must(await db.from("brands").upsert(feed.brands, { onConflict: "slug", ignoreDuplicates: true }).select("id"), "brands");
  const brandId = await idsBySlug("brands");
  const categoryId = await addCategories(feed.categories);

  await uploadPhotos(products.flatMap((p) => p.images));

  // A product keeps its slug (its address) when CEG renames it: match by item code first.
  const known = new Map<string, string>();
  const active: { id: string; sku: string }[] = [];
  for (let from = 0; ; from += 1000) {
    const page = must(
      await db.from("products").select("id, slug, sku, status").eq("supplier_id", supplierId).order("id").range(from, from + 999),
      "existing products",
    );
    page.forEach((r) => {
      known.set(r.sku, r.slug);
      if (r.status === "active") active.push({ id: r.id, sku: r.sku });
    });
    if (page.length < 1000) break;
  }

  const slugOf = (p: CegProduct) => known.get(p.code) ?? `${fold(p.name).slice(0, 70).replace(/-+$/, "")}-ceg-${fold(p.code)}`;
  // two codes that fold to the same slug would overwrite each other in the upsert
  const slugs = new Map<string, string>();
  for (const p of products) {
    const other = slugs.get(slugOf(p));
    if (other) throw new Error(`Products ${other} and ${p.code} get the same slug ${slugOf(p)}`);
    slugs.set(slugOf(p), p.code);
  }

  let discountPct = 0;
  if (existsSync(COSTS)) {
    discountPct = (JSON.parse(readFileSync(COSTS, "utf8")) as { discount_pct: number }).discount_pct;
    if (!(discountPct >= 0 && discountPct < 100)) throw new Error(`${COSTS}: discount_pct must be between 0 and 100`);
  }
  console.log(
    existsSync(COSTS)
      ? `Purchase prices: list price less the discount from ${COSTS}`
      : `Purchase prices: ${COSTS} not found, the list price is booked as the cost`,
  );

  let done = 0;
  for (const batch of chunks(products)) {
    const rows = must(
      await db
        .from("products")
        .upsert(
          batch.map((p) => {
            if (!categoryId[p.category_slug]) throw new Error(`${p.code}: unknown category ${p.category_slug}`);
            if (!brandId[p.brand_slug]) throw new Error(`${p.code}: unknown brand ${p.brand_slug}`);
            return {
              slug: slugOf(p),
              name: p.name,
              brand_id: brandId[p.brand_slug],
              supplier_id: supplierId,
              category_id: categoryId[p.category_slug],
              sku: p.code,
              ean: p.ean,
              short_description: p.short_description,
              description: p.description,
              price_gross_cents: cegGrossCents(p.price_net_eur),
              vat_rate: CEG_VAT_RATE,
              weight_kg: p.weight_kg,
              shipping_class: "courier",
              warranty_months: 24,
              safety_info: SAFETY_INFO,
              status: "active",
              // the feed has no stock: sold on order
              in_stock: null,
              is_listed: true,
            };
          }),
          { onConflict: "slug" },
        )
        .select("id, sku"),
      "products",
    );
    const ids = Object.fromEntries(rows.map((r) => [r.sku, r.id]));
    const batchIds = rows.map((r) => r.id);
    for (const table of ["product_specs", "product_images"])
      must(await db.from(table).delete().in("product_id", batchIds).select("product_id"), `clear ${table}`);
    const specs = batch.flatMap((p) => p.specs.map((s, i) => ({ ...s, product_id: ids[p.code], sort_order: i })));
    const images = batch.flatMap((p) => p.images.map((path, i) => ({ product_id: ids[p.code], path, alt: p.name, sort_order: i })));
    for (const part of chunks(specs, 500)) must(await db.from("product_specs").insert(part).select("id"), "specs");
    for (const part of chunks(images, 500)) must(await db.from("product_images").insert(part).select("id"), "images");
    const costs = batch.map((p) => ({ product_id: ids[p.code], purchase_price_net_cents: cegCostCents(p.price_net_eur, discountPct) }));
    must(await db.from("product_costs").upsert(costs, { onConflict: "product_id" }).select("product_id"), "costs");
    done += batch.length;
    if (done % 500 < CHUNK) console.log(`  products ${done}/${products.length}`);
  }

  // Products that left the selection (brand no longer allowed, gone from the feed, no photo any more)
  // stay in old orders but disappear from the shop.
  const current = new Set(products.map((p) => p.code));
  const gone = active.filter((r) => !current.has(r.sku)).map((r) => r.id);
  for (const batch of chunks(gone))
    must(await db.from("products").update({ status: "archived" }).in("id", batch).select("id"), "archive");

  await syncAssortment(db);
  console.log(`Done: ${products.length} products listed (on order), ${gone.length} archived.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
