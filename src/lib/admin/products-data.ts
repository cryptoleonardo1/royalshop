import "server-only";
import { createClient } from "@/lib/supabase/server";
import { foldText } from "@/lib/format";
import { requireAdmin } from "./auth";

// Admin product overview: every product in the database (also hidden and archived ones) with its supplier and
// the supplier's own code, so an order can be placed with the supplier straight away.
// Reads run as the signed-in admin (RLS "admin all").

export interface AdminProductRow {
  id: string;
  slug: string;
  name: string;
  brand: string;
  supplierSlug: string;
  supplier: string;
  // the code the supplier knows the product by: CEG ITEM_ID, AG IntKod, the maker's code elsewhere
  sku: string | null;
  ean: string | null;
  priceGrossCents: number;
  vatRate: number;
  priceOnRequest: boolean;
  inStock: boolean | null;
  status: "draft" | "active" | "archived";
  // why the product is not on the storefront; null = it is shown
  hidden: "archived" | "draft" | "not_in_assortment" | "unlisted" | null;
}

export interface AdminProductFilters {
  q?: string;
  supplier?: string; // supplier slug
  shown?: boolean; // only products shown on the storefront
  page?: number;
}

export const ADMIN_PRODUCTS_PAGE = 50;

// Where the supplier lists the product, when its code alone does not find it (3gon has no codes in its shop:
// our slug is the address on 3gonshop.sk).
export function supplierProductUrl(supplierSlug: string, slug: string): string | null {
  return supplierSlug === "3gon" ? `https://www.3gonshop.sk/${slug}` : null;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function listProducts(filters: AdminProductFilters) {
  await requireAdmin();
  const db = await createClient();

  const [suppliers, assortment] = await Promise.all([
    db.from("suppliers").select("id, slug, name").order("name"),
    db.from("shop_assortment").select("supplier_id, brand_id"),
  ]);
  if (suppliers.error) throw new Error(`Suppliers: ${suppliers.error.message}`);
  if (assortment.error) throw new Error(`Assortment: ${assortment.error.message}`);
  const allowed = new Set(assortment.data.map((a) => `${a.supplier_id}/${a.brand_id}`));

  const page = Math.max(1, filters.page ?? 1);
  // the view holds exactly the active products of the assortment
  let query = db
    .from(filters.shown ? "shop_products" : "products")
    .select(
      `id, slug, name, sku, ean, price_gross_cents, vat_rate, price_on_request, in_stock, status, is_listed,
       brand_id, supplier_id, brand:brands(name), supplier:suppliers(slug, name)`,
      { count: "exact" },
    );
  if (filters.shown) query = query.eq("is_listed", true);
  const supplierId = suppliers.data.find((s) => s.slug === filters.supplier)?.id;
  if (filters.supplier) query = query.eq("supplier_id", supplierId ?? "00000000-0000-0000-0000-000000000000");
  // every word as a prefix against name, code, EAN and short text (the storefront search index)
  const words = foldText(filters.q ?? "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 8);
  if (words.length) query = query.textSearch("search_vector", words.map((w) => `${w}:*`).join(" & "), { config: "simple" });

  const { data, error, count } = await query
    .order("name")
    .order("id")
    .range((page - 1) * ADMIN_PRODUCTS_PAGE, page * ADMIN_PRODUCTS_PAGE - 1);
  if (error) throw new Error(`Products: ${error.message}`);

  const rows: AdminProductRow[] = (data as any[]).map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    brand: p.brand?.name ?? "",
    supplierSlug: p.supplier?.slug ?? "",
    supplier: p.supplier?.name ?? "",
    sku: p.sku,
    ean: p.ean,
    priceGrossCents: p.price_gross_cents,
    vatRate: Number(p.vat_rate),
    priceOnRequest: p.price_on_request,
    inStock: p.in_stock,
    status: p.status,
    hidden:
      p.status !== "active"
        ? p.status
        : !allowed.has(`${p.supplier_id}/${p.brand_id}`)
          ? "not_in_assortment"
          : !p.is_listed
            ? "unlisted"
            : null,
  }));
  const total = count ?? rows.length;
  return {
    rows,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / ADMIN_PRODUCTS_PAGE)),
    suppliers: suppliers.data.map((s) => ({ slug: s.slug as string, name: s.name as string })),
  };
}
