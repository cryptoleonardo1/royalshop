import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { createPublicClient } from "@/lib/supabase/admin";
import { foldText } from "@/lib/format";
import { productImageUrl } from "@/lib/product-image";
import {
  assembleListing,
  listingArgs,
  PAGE_SIZE,
  parseFilters,
  type Listing,
  type ListingArgs,
  type RawListing,
  type SearchParams,
} from "@/lib/listing";
import { DEFAULT_SHIPPING_RATES, type ShippingRate } from "@/lib/shipping";
import { BLADE_CATEGORY, bladeIncluded, type MachineBlades } from "@/lib/accessories";
import { fullRows, HOME_COLLECTIONS, type HomeCollection } from "@/lib/home-picks";

// Public catalog reads. Everything here goes through the anon key (RLS: active products only)
// and is cached under the "catalog" tag, so admin edits can call revalidateTag("catalog").
// Only the assortment is shown (view shop_products = allowed supplier + brand pairs, see
// supabase/seed-data/shop-assortment.json); other products act as if they were not in the database.
// Nothing here loads the whole catalog: lists, filters and counts are computed in SQL (catalog_listing,
// catalog_overview), so a cache entry holds one page, not ~10 000 products.

export type BatteryPlatform = "LXT_18V" | "XGT_40V" | "CXT_12V" | "none";
export type ShippingClass = "courier" | "own_transport" | "pickup_only";

export interface Category {
  id: string;
  parentId: string | null;
  slug: string;
  name: string;
  description: string | null;
  sortOrder: number;
  // active products in this category and all of its descendants
  productCount: number;
}

export interface ProductSpec {
  key: string;
  label: string;
  value: string;
  unit: string | null;
  isFilterable: boolean;
}

export interface ProductSummary {
  id: string;
  slug: string;
  name: string;
  sku: string | null;
  priceGrossCents: number;
  compareAtPriceCents: number | null;
  // "Cena na požiadanie": price is hidden and the product cannot be bought online.
  priceOnRequest: boolean;
  // Supplier stock: false = not in stock, cannot be ordered; null = the supplier does not report stock.
  inStock: boolean | null;
  vatRate: number;
  batteryPlatform: BatteryPlatform;
  isKit: boolean;
  shippingClass: ShippingClass;
  isFeatured: boolean;
  createdAt: string;
  brand: { slug: string; name: string };
  category: { slug: string; name: string };
  leadDays: { min: number; max: number };
  image: { path: string; alt: string | null } | null;
  specs: ProductSpec[];
  // Omnibus reference: lowest price in the 30 days before the current price took effect.
  // Set only for discounted products; the discount is computed from this, not from compare_at.
  lowestPrice30dCents: number | null;
}

export interface ProductDetail extends ProductSummary {
  ean: string | null;
  shortDescription: string | null;
  description: string | null;
  weightKg: number | null;
  warrantyMonths: number;
  manufacturerWarrantyNote: string | null;
  safetyInfo: string | null;
  rentalUrl: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  images: { path: string; alt: string | null }[];
  documents: { type: string; title: string; path: string }[];
  manufacturer: {
    name: string | null;
    address: string | null;
    email: string | null;
    website: string | null;
  };
  batteries: ProductSummary[];
  // add-ons offered next to the buy box (e.g. diamond blades that fit this machine)
  accessories: ProductSummary[];
  // sets that contain this product (related_products type 'alternative'), cheapest first
  sets: ProductSummary[];
}

export interface ShopSettings {
  companyName: string;
  street: string | null;
  city: string | null;
  zip: string | null;
  ico: string | null;
  dic: string | null;
  icDph: string | null;
  registerInfo: string | null;
  email: string | null;
  phone: string | null;
  iban: string | null; // our account for payments by bank transfer (src/lib/bank-transfer.ts)
  swift: string | null;
  shippingRates: ShippingRate[]; // delivery price by order weight
  freeShippingThresholdCents: number | null; // null = no free shipping
  pickupAddress: string | null;
  pickupHours: string | null;
  handlingDays: number;
}

const SUMMARY_SELECT = `
  id, slug, name, sku, price_gross_cents, compare_at_price_cents, price_on_request, in_stock, vat_rate, battery_platform, is_kit,
  shipping_class, is_featured, created_at,
  brand:brands(slug, name),
  category:categories(slug, name),
  supplier:suppliers(lead_time_days_min, lead_time_days_max),
  images:product_images(path, alt, sort_order),
  specs:product_specs(key, label, value, unit, is_filterable, sort_order)
`;

const DETAIL_SELECT = `
  ${SUMMARY_SELECT},
  ean, short_description, description, weight_kg, warranty_months, manufacturer_warranty_note, safety_info,
  rental_url, seo_title, seo_description,
  brand_gpsr:brands(manufacturer_name, manufacturer_address, manufacturer_email, website),
  documents:product_documents(type, title, path)
`;

// Untyped rows (no generated DB types yet); mapped into the shapes above in one place.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

const bySort = (a: Row, b: Row) => (a.sort_order ?? 0) - (b.sort_order ?? 0);

function toSummary(r: Row, lowestPrice30dCents: number | null = null): ProductSummary {
  const images = [...(r.images ?? [])].sort(bySort);
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    sku: r.sku,
    priceGrossCents: r.price_gross_cents,
    compareAtPriceCents: r.compare_at_price_cents,
    priceOnRequest: r.price_on_request ?? false,
    inStock: r.in_stock ?? null,
    vatRate: Number(r.vat_rate),
    batteryPlatform: r.battery_platform,
    isKit: r.is_kit,
    shippingClass: r.shipping_class,
    isFeatured: r.is_featured,
    createdAt: r.created_at,
    brand: { slug: r.brand?.slug ?? "", name: r.brand?.name ?? "" },
    category: { slug: r.category?.slug ?? "", name: r.category?.name ?? "" },
    leadDays: {
      min: r.supplier?.lead_time_days_min ?? 2,
      max: r.supplier?.lead_time_days_max ?? 2,
    },
    image: images[0] ? { path: productImageUrl(images[0].path), alt: images[0].alt } : null,
    specs: [...(r.specs ?? [])].sort(bySort).map((s: Row) => ({
      key: s.key,
      label: s.label,
      value: s.value,
      unit: s.unit,
      isFilterable: s.is_filterable,
    })),
    lowestPrice30dCents,
  };
}

const isMarkedDown = (r: Row) => r.compare_at_price_cents != null && r.compare_at_price_cents > r.price_gross_cents;

async function lowestPrice30d(db: ReturnType<typeof createPublicClient>, productId: string): Promise<number | null> {
  const { data, error } = await db.rpc("lowest_price_30d", {
    p_product_id: productId,
  });
  if (error) fail("lowest price", error);
  return data ?? null;
}

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`catalog: ${what} failed${error ? `: ${error.message}` : ""}`);
}

function tagCatalog() {
  cacheLife("hours");
  cacheTag("catalog");
}

// Storefront products = the view shop_products: active products of an allowed (supplier, brand) pair.
const SHOP_PRODUCTS = "shop_products";

// ───────────────────────────── Overview (counts) ─────────────────────────────

interface Overview {
  // listed products directly in a category, by category id
  categories: Record<string, number>;
  brands: { slug: string; name: string; count: number; categories: string[] }[];
  lead: { min: number | null; max: number | null };
}

async function getOverview(): Promise<Overview> {
  "use cache";
  tagCatalog();
  const { data, error } = await createPublicClient().rpc("catalog_overview");
  if (error) fail("overview", error);
  return data as Overview;
}

// ───────────────────────────── Categories ─────────────────────────────

export async function getCategories(): Promise<Category[]> {
  "use cache";
  tagCatalog();
  const [cats, overview] = await Promise.all([
    createPublicClient().from("categories").select("id, parent_id, slug, name, description, sort_order").order("sort_order"),
    getOverview(),
  ]);
  if (cats.error) fail("categories", cats.error);

  const rows = cats.data as Row[];
  const childrenOf = (id: string) => rows.filter((c) => c.parent_id === id);
  const total = (id: string): number =>
    (overview.categories[id] ?? 0) + childrenOf(id).reduce((sum, c) => sum + total(c.id), 0);

  return rows.map((c) => ({
    id: c.id,
    parentId: c.parent_id,
    slug: c.slug,
    name: c.name,
    description: c.description,
    sortOrder: c.sort_order,
    productCount: total(c.id),
  }));
}

export async function getTopCategories(): Promise<Category[]> {
  const all = await getCategories();
  return all.filter((c) => !c.parentId);
}

// Categories for the header menu and the home grid. With a small assortment (one brand) only one or two
// top-level categories have products, so each of them is replaced by its non-empty subcategories.
// As soon as more brands fill more top-level categories, this returns the top level again.
const MIN_NAV_CATEGORIES = 3;

export async function getNavCategories(): Promise<Category[]> {
  const all = await getCategories();
  const top = all.filter((c) => !c.parentId && c.productCount > 0);
  if (top.length >= MIN_NAV_CATEGORIES) return top;
  return top.flatMap((t) => {
    const children = all.filter((c) => c.parentId === t.id && c.productCount > 0);
    return children.length > 1 ? children : [t];
  });
}

export interface CategoryContext {
  category: Category;
  // root first, the category itself excluded
  ancestors: Category[];
  children: Category[];
  siblings: Category[];
}

export async function getCategoryContext(slug: string): Promise<CategoryContext | null> {
  const all = await getCategories();
  const category = all.find((c) => c.slug === slug);
  if (!category) return null;
  const ancestors: Category[] = [];
  let parentId = category.parentId;
  while (parentId) {
    const parent = all.find((c) => c.id === parentId);
    if (!parent) break;
    ancestors.unshift(parent);
    parentId = parent.parentId;
  }
  return {
    category,
    ancestors,
    children: all.filter((c) => c.parentId === category.id && c.productCount > 0),
    siblings: category.parentId ? all.filter((c) => c.parentId === category.parentId && c.productCount > 0) : [],
  };
}

// ───────────────────────────── Product lists ─────────────────────────────

const LIST_SPECS = 6;
// read from list data by the cart blade reminder (getMachineBlades)
const LIST_SPEC_KEYS = new Set(["blade_included"]);

// Lists show a few specs per card; the full table stays on the product page.
function toCard(r: Row, lowestPrice30dCents: number | null = null): ProductSummary {
  const p = toSummary(r, lowestPrice30dCents);
  return { ...p, specs: p.specs.filter((s, i) => i < LIST_SPECS || s.isFilterable || LIST_SPEC_KEYS.has(s.key)) };
}

// keeps the request URL short (ids go into the query string)
const ID_CHUNK = 100;

// Listed shop products by id, in the order of `ids`; ids that are not sold (any more) are left out.
async function cardsById(ids: string[], refs?: Map<string, number | null>): Promise<ProductSummary[]> {
  if (ids.length === 0) return [];
  const db = createPublicClient();
  const chunks = Array.from({ length: Math.ceil(ids.length / ID_CHUNK) }, (_, i) =>
    ids.slice(i * ID_CHUNK, (i + 1) * ID_CHUNK),
  );
  const rows = (
    await Promise.all(
      chunks.map(async (chunk) => {
        const { data, error } = await db.from(SHOP_PRODUCTS).select(SUMMARY_SELECT).eq("is_listed", true).in("id", chunk);
        if (error) fail("products", error);
        return data as Row[];
      }),
    )
  ).flat();
  // callers without reference prices from the listing: look them up for the few marked-down products
  const lowest =
    refs ??
    new Map(await Promise.all(rows.filter(isMarkedDown).map(async (r) => [r.id, await lowestPrice30d(db, r.id)] as const)));
  const byId = new Map(rows.map((r) => [r.id as string, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    return r ? [toCard(r, lowest.get(id) ?? null)] : [];
  });
}

// What a listing page shows: products of a category subtree and / or matching a search query.
export interface ListingScope {
  category?: string; // category slug, with all descendants
  query?: string; // free text (model, SKU, EAN)
}

// Prefix match on every word against products.search_vector (unaccented name, SKU, EAN, short text).
function searchQuery(query: string | undefined): string | null {
  if (query == null) return null;
  const words = foldText(query)
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 8);
  // nothing searchable: match nothing rather than everything
  return words.length ? words.map((w) => `${w}:*`).join(" & ") : "";
}

async function loadListing(
  category: string | null,
  tsquery: string | null,
  args: ListingArgs,
): Promise<{ raw: RawListing; items: ProductSummary[] }> {
  "use cache";
  tagCatalog();
  const { data, error } = await createPublicClient().rpc("catalog_listing", {
    p_category: category,
    p_query: tsquery,
    ...args,
  });
  if (error) fail("listing", error);
  const raw = data as RawListing;
  const items = await cardsById(
    raw.items.map((i) => i.id),
    new Map(raw.items.map((i) => [i.id, i.ref])),
  );
  return { raw, items };
}

const EMPTY_LISTING: RawListing = {
  scopeTotal: 0,
  total: 0,
  page: 1,
  pageCount: 1,
  priceMin: null,
  priceMax: null,
  sale: { any: false, count: 0 },
  kit: { hasKit: false, hasSolo: false, kit: 0, solo: 0 },
  brands: [],
  platforms: [],
  delivery: [],
  specs: [],
  items: [],
};

// One page of a listing with its filters, built in the database. Cached per (scope, normalised filters).
export async function getListing(
  scope: ListingScope,
  searchParams: SearchParams,
  handlingDays: number,
  pageSize = PAGE_SIZE,
): Promise<Listing> {
  const filters = parseFilters(searchParams);
  const tsquery = searchQuery(scope.query);
  if (tsquery === "") return assembleListing(EMPTY_LISTING, filters, handlingDays, []);
  const { raw, items } = await loadListing(
    scope.category ?? null,
    tsquery,
    listingArgs(filters, handlingDays, pageSize),
  );
  return assembleListing(raw, filters, handlingDays, items);
}

// Every listed machine with the diamond blades that fit it (related_products type 'accessory'),
// for the cart reminder.
export async function getMachineBlades(): Promise<MachineBlades<ProductSummary>[]> {
  "use cache";
  tagCatalog();
  const db = createPublicClient();
  const { raw, items: blades } = await loadListing(BLADE_CATEGORY, null, listingArgs(parseFilters({}), 0, 500));
  if (raw.total === 0) return [];
  const bladeById = new Map(blades.filter((b) => !b.priceOnRequest).map((b) => [b.id, b]));
  const related = await db
    .from("related_products")
    .select("product_id, related_id")
    .eq("type", "accessory")
    .in("related_id", [...bladeById.keys()]);
  if (related.error) fail("machine blades", related.error);
  const pairs = related.data as Row[];
  const machines = new Map((await cardsById([...new Set(pairs.map((r) => r.product_id as string))])).map((m) => [m.id, m]));
  const fits = new Map<string, MachineBlades<ProductSummary>>();
  for (const r of pairs) {
    const machine = machines.get(r.product_id);
    const blade = bladeById.get(r.related_id);
    if (!machine || !blade) continue;
    const entry = fits.get(machine.slug) ?? {
      slug: machine.slug,
      name: machine.name,
      bladeIncluded: bladeIncluded(machine.specs),
      blades: [],
    };
    entry.blades.push(blade);
    fits.set(machine.slug, entry);
  }
  return [...fits.values()];
}

export async function getFeaturedProducts(limit = 6): Promise<ProductSummary[]> {
  "use cache";
  tagCatalog();
  const { data, error } = await createPublicClient()
    .from(SHOP_PRODUCTS)
    .select("id")
    .eq("is_listed", true)
    .eq("is_featured", true)
    .order("name")
    .order("id")
    .limit(limit);
  if (error) fail("featured", error);
  return cardsById((data as Row[]).map((r) => r.id));
}

export interface HomeCollectionProducts extends HomeCollection {
  products: ProductSummary[];
}

// Seasonal tips on the home page (src/lib/home-picks.ts): the hand-picked products that are listed right now,
// in the picked order. A collection past its last day, or with fewer than three products left, is dropped.
// The date is read inside the cache entry, so a section disappears within the cache lifetime of its last day.
export async function getHomeCollections(): Promise<HomeCollectionProducts[]> {
  "use cache";
  tagCatalog();
  const today = new Date().toISOString().slice(0, 10);
  const current = HOME_COLLECTIONS.filter((c) => !c.until || c.until >= today);
  const slugs = [...new Set(current.flatMap((c) => c.slugs))];
  if (slugs.length === 0) return [];
  const { data, error } = await createPublicClient().from(SHOP_PRODUCTS).select("id, slug").eq("is_listed", true).in("slug", slugs);
  if (error) fail("home collections", error);
  const idBySlug = new Map((data as Row[]).map((r) => [r.slug as string, r.id as string]));
  const cards = new Map((await cardsById([...idBySlug.values()])).map((p) => [p.slug, p]));
  return current
    .map((c) => ({ ...c, products: fullRows(c.slugs.flatMap((s) => cards.get(s) ?? [])) }))
    .filter((c) => c.products.length > 0);
}

export async function getSaleProducts(limit = 6): Promise<ProductSummary[]> {
  const { items } = await loadListing(null, null, listingArgs(parseFilters({ akcia: "1", zoradit: "zlava" }), 0, limit));
  return items;
}

export interface BrandSummary {
  slug: string;
  name: string;
  productCount: number;
  // top-level categories the brand has products in, in category order
  categories: string[];
}

export async function getBrands(): Promise<BrandSummary[]> {
  const [overview, categories] = await Promise.all([getOverview(), getCategories()]);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const rootOf = (id: string): Category | undefined => {
    let c = byId.get(id);
    while (c?.parentId) c = byId.get(c.parentId);
    return c;
  };
  return overview.brands
    .map((b) => ({
      slug: b.slug,
      name: b.name,
      productCount: b.count,
      categories: [...new Set(b.categories.flatMap((id) => rootOf(id) ?? []))]
        .sort((x, y) => x.sortOrder - y.sortOrder)
        .map((c) => c.name),
    }))
    .sort((a, b) => b.productCount - a.productCount || a.name.localeCompare(b.name, "sk"));
}

// Shortest and longest supplier lead time among the listed products (home page "2–5 dní").
export async function getLeadDaysRange(): Promise<{ min: number; max: number }> {
  const { lead } = await getOverview();
  return { min: lead.min ?? 2, max: lead.max ?? 2 };
}

// Product pages prerendered at build time. Only the featured ones: prerendering all ~2 400 listed products
// ran the build workers out of memory (2026-11-26, local and on Vercel). Every other product page is rendered
// on its first visit and then served from the cache (Cache Components + Partial Prefetching).
export async function getProductSlugs(): Promise<string[]> {
  const featured = await getFeaturedProducts(200);
  if (featured.length > 0) return featured.map((p) => p.slug);
  // Cache Components needs at least one param to validate the route.
  const { items } = await loadListing(null, null, listingArgs(parseFilters({}), 0, 1));
  return items.map((p) => p.slug);
}

// ───────────────────────────── Product detail ─────────────────────────────

// Unlisted products (is_listed = false, e.g. Honda engine variants from the price list) keep their page:
// the cart links to it.
export async function getProduct(slug: string): Promise<ProductDetail | null> {
  "use cache";
  tagCatalog();
  const db = createPublicClient();
  const { data, error } = await db
    .from(SHOP_PRODUCTS)
    .select(DETAIL_SELECT)
    .eq("slug", slug)
    .maybeSingle();
  if (error) fail("product", error);
  if (!data) return null;
  const r = data as Row;

  const [lowest, related] = await Promise.all([
    isMarkedDown(r) ? lowestPrice30d(db, r.id) : null,
    db.from("related_products").select("related_id, type").eq("product_id", r.id),
  ]);
  if (related.error) fail("related products", related.error);

  const relatedOf = (type: string) =>
    new Set((related.data as Row[]).filter((x) => x.type === type).map((x) => x.related_id));
  const batteryIds = relatedOf("battery");
  const accessoryIds = relatedOf("accessory");
  const byName = (a: ProductSummary, b: ProductSummary) => a.name.localeCompare(b.name, "sk");
  const [batteries, accessories, sets] = await Promise.all([
    cardsById([...batteryIds]).then((list) => list.sort(byName)),
    cardsById([...accessoryIds]).then((list) => list.sort(byName)),
    cardsById([...relatedOf("alternative")]).then((list) => list.sort((a, b) => a.priceGrossCents - b.priceGrossCents)),
  ]);

  return {
    ...toSummary(r, lowest),
    ean: r.ean,
    shortDescription: r.short_description,
    description: r.description,
    weightKg: r.weight_kg == null ? null : Number(r.weight_kg),
    warrantyMonths: r.warranty_months,
    manufacturerWarrantyNote: r.manufacturer_warranty_note,
    safetyInfo: r.safety_info,
    rentalUrl: r.rental_url,
    seoTitle: r.seo_title,
    seoDescription: r.seo_description,
    images: [...(r.images ?? [])].sort(bySort).map((i: Row) => ({ path: productImageUrl(i.path), alt: i.alt })),
    documents: r.documents ?? [],
    manufacturer: {
      name: r.brand_gpsr?.manufacturer_name ?? null,
      address: r.brand_gpsr?.manufacturer_address ?? null,
      email: r.brand_gpsr?.manufacturer_email ?? null,
      website: r.brand_gpsr?.website ?? null,
    },
    batteries,
    accessories,
    sets,
  };
}

// ───────────────────────────── Settings ─────────────────────────────

export async function getShopSettings(): Promise<ShopSettings> {
  "use cache";
  tagCatalog();
  const { data, error } = await createPublicClient().from("company_settings").select("*").eq("id", 1).maybeSingle();
  if (error) fail("settings", error);
  const s = (data ?? {}) as Row;
  return {
    companyName: s.company_name ?? "Royal Shop",
    street: s.street ?? null,
    city: s.city ?? null,
    zip: s.zip ?? null,
    ico: s.ico ?? null,
    dic: s.dic ?? null,
    icDph: s.ic_dph ?? null,
    registerInfo: s.register_info ?? null,
    email: s.email ?? null,
    phone: s.phone ?? null,
    iban: s.iban ?? null,
    swift: s.swift ?? null,
    shippingRates:
      Array.isArray(s.shipping_rates) && s.shipping_rates.length ? s.shipping_rates : DEFAULT_SHIPPING_RATES,
    freeShippingThresholdCents: s.free_shipping_threshold_cents ?? null,
    pickupAddress: s.pickup_address ?? null,
    pickupHours: s.pickup_hours ?? null,
    handlingDays: s.handling_days ?? 1,
  };
}
