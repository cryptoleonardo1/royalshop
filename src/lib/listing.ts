import type { BatteryPlatform, ProductSummary } from "./catalog";
import { deliveryDays, formatSpecValue, PLATFORM_LABEL } from "./format";

// Category / listing filters driven by URL search params (shareable, work without JS).
// Facet counts are computed per group with every *other* group applied, so an option shows
// how many products you would get by ticking it.
// Filtering, sorting, paging and the counts run in SQL (catalog_listing, migration 20261202000001): the
// catalog is too large to filter in JS. This file turns URL params into the function's arguments and its
// result into facets.

export type SearchParams = Record<string, string | string[] | undefined>;

export const SORTS = [
  { value: "odporucane", label: "Odporúčané" },
  { value: "cena-asc", label: "Od najlacnejších" },
  { value: "cena-desc", label: "Od najdrahších" },
  { value: "zlava", label: "Najväčšia zľava" },
  { value: "nazov", label: "Podľa názvu" },
] as const;
export type Sort = (typeof SORTS)[number]["value"];

// 12 = four rows of three (half the scrolling of 24) and full rows in the two-column layout too
export const PAGE_SIZE = 12;

const PLATFORM_SLUG: Record<BatteryPlatform, string> = {
  LXT_18V: "lxt",
  XGT_40V: "xgt",
  CXT_12V: "cxt",
  none: "siet",
};
const PLATFORM_OF_SLUG = Object.fromEntries(
  Object.entries(PLATFORM_SLUG).map(([platform, slug]) => [slug, platform]),
) as Record<string, BatteryPlatform>;
const SPEC_PREFIX = "p_";

export interface Filters {
  brands: string[];
  platforms: string[];
  kit: "sada" | "solo" | null;
  sale: boolean;
  priceMin: number | null; // EUR
  priceMax: number | null; // EUR
  deliveryMax: number | null; // business days
  specs: Record<string, string[]>;
  sort: Sort;
  page: number;
}

const list = (v: string | string[] | undefined): string[] =>
  (Array.isArray(v) ? v : v ? [v] : [])
    .flatMap((s) => s.split(","))
    .map((s) => s.trim())
    .filter(Boolean);
const first = (v: string | string[] | undefined) => list(v)[0];
const positiveInt = (v: string | undefined) => {
  const n = v ? Number.parseInt(v, 10) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

export function parseFilters(sp: SearchParams): Filters {
  const kit = first(sp.vybava);
  const sort = first(sp.zoradit);
  const specs: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(sp)) {
    if (key.startsWith(SPEC_PREFIX) && key.length > SPEC_PREFIX.length) {
      const values = list(value);
      if (values.length) specs[key.slice(SPEC_PREFIX.length)] = values;
    }
  }
  return {
    brands: list(sp.znacka),
    platforms: list(sp.platforma),
    kit: kit === "sada" || kit === "solo" ? kit : null,
    sale: first(sp.akcia) === "1",
    priceMin: positiveInt(first(sp.cena_od)),
    priceMax: positiveInt(first(sp.cena_do)),
    deliveryMax: positiveInt(first(sp.dodanie)),
    specs,
    sort: SORTS.some((s) => s.value === sort) ? (sort as Sort) : "odporucane",
    page: Math.max(1, positiveInt(first(sp.strana)) ?? 1),
  };
}

// ───────────────────────────── Arguments of catalog_listing() ─────────────────────────────

export interface ListingArgs {
  p_brands: string[] | null;
  p_platforms: string[] | null;
  p_kit: boolean | null;
  p_sale: boolean;
  p_price_min: number | null; // cents
  p_price_max: number | null;
  p_lead_max: number | null; // supplier lead time in days
  p_specs: Record<string, string[]>;
  p_sort: Sort;
  p_page: number;
  p_page_size: number;
}

const MAX_PRICE_EUR = 10_000_000;

// Normalised (sorted, bounded), so equal filters give the same cache key whatever the URL order was.
export function listingArgs(f: Filters, handlingDays: number, pageSize = PAGE_SIZE): ListingArgs {
  const set = (values: string[]) => [...new Set(values)].sort().slice(0, 50);
  const cents = (eur: number | null) => (eur == null ? null : Math.min(eur, MAX_PRICE_EUR) * 100);
  return {
    p_brands: f.brands.length ? set(f.brands) : null,
    // an unknown platform slug still filters (to nothing) instead of being ignored
    p_platforms: f.platforms.length ? set(f.platforms.flatMap((slug) => PLATFORM_OF_SLUG[slug] ?? [])) : null,
    p_kit: f.kit == null ? null : f.kit === "sada",
    p_sale: f.sale,
    p_price_min: cents(f.priceMin),
    p_price_max: cents(f.priceMax),
    // business days to the customer -> supplier lead time (inverse of deliveryDays)
    p_lead_max: f.deliveryMax == null ? null : f.deliveryMax - deliveryDays({ min: 0, max: 0 }, handlingDays).max,
    p_specs: Object.fromEntries(
      Object.keys(f.specs)
        .sort()
        .slice(0, 20)
        .map((key) => [key, set(f.specs[key])]),
    ),
    p_sort: f.sort,
    p_page: Math.min(f.page, 100_000),
    p_page_size: pageSize,
  };
}

// ───────────────────────────── Result of catalog_listing() ─────────────────────────────

export interface RawListing {
  scopeTotal: number; // products of the category / search before any filter
  total: number;
  page: number; // clamped to the last page
  pageCount: number;
  priceMin: number | null; // cents, of the unfiltered set
  priceMax: number | null;
  sale: { any: boolean; count: number };
  kit: { hasKit: boolean; hasSolo: boolean; kit: number; solo: number };
  brands: { slug: string; name: string; count: number }[];
  platforms: { value: BatteryPlatform; count: number }[];
  delivery: { leadMax: number; count: number }[];
  specs: {
    key: string;
    label: string;
    unit: string | null;
    seen: number;
    values: { value: string; count: number }[];
  }[];
  // the page, in order; ref = Omnibus reference price of a discounted product
  items: { id: string; ref: number | null }[];
}

export interface FacetOption {
  value: string;
  label: string;
  count: number;
  checked: boolean;
}
export interface Facet {
  param: string; // search param name
  label: string;
  type: "checkbox" | "radio";
  options: FacetOption[];
}

export interface Listing {
  filters: Filters;
  facets: Facet[];
  price: { min: number; max: number }; // EUR bounds of the unfiltered set
  scopeTotal: number; // products of the category / search before any filter
  total: number;
  pageCount: number;
  items: ProductSummary[];
  activeCount: number;
}

const MAX_SPEC_OPTIONS = 8;

export function assembleListing(raw: RawListing, f: Filters, handlingDays: number, items: ProductSummary[]): Listing {
  const facets: Facet[] = [];

  if (raw.brands.length > 1) {
    facets.push({
      param: "znacka",
      label: "Značka",
      type: "checkbox",
      options: raw.brands.map((b) => ({
        value: b.slug,
        label: b.name,
        count: b.count,
        checked: f.brands.includes(b.slug),
      })),
    });
  }

  if (raw.platforms.length > 1) {
    const counts = new Map(raw.platforms.map((p) => [p.value, p.count]));
    const order: BatteryPlatform[] = ["LXT_18V", "XGT_40V", "CXT_12V", "none"];
    facets.push({
      param: "platforma",
      label: "Batériová platforma",
      type: "checkbox",
      options: order
        .filter((pl) => counts.has(pl))
        .map((pl) => ({
          value: PLATFORM_SLUG[pl],
          label: pl === "none" ? "Sieťové a motorové" : PLATFORM_LABEL[pl],
          count: counts.get(pl) ?? 0,
          checked: f.platforms.includes(PLATFORM_SLUG[pl]),
        })),
    });
  }

  // Kit vs. solo (only meaningful for cordless tools)
  if (raw.kit.hasKit && raw.kit.hasSolo) {
    facets.push({
      param: "vybava",
      label: "Výbava",
      type: "radio",
      options: [
        { value: "sada", label: "Sada s batériami", count: raw.kit.kit, checked: f.kit === "sada" },
        { value: "solo", label: "Bez batérií (solo)", count: raw.kit.solo, checked: f.kit === "solo" },
      ],
    });
  }

  // Delivery time: "within N days" for every distinct time except the longest one (that is everything)
  const delivery = raw.delivery
    .map((d) => ({ days: deliveryDays({ min: d.leadMax, max: d.leadMax }, handlingDays).max, count: d.count }))
    .sort((a, b) => a.days - b.days);
  if (delivery.length > 1) {
    facets.push({
      param: "dodanie",
      label: "Dodanie",
      type: "radio",
      options: delivery.slice(0, -1).map(({ days }) => ({
        value: String(days),
        label: days === 1 ? "Do 1 pracovného dňa" : `Do ${days} pracovných dní`,
        count: delivery.filter((d) => d.days <= days).reduce((sum, d) => sum + d.count, 0),
        checked: f.deliveryMax === days,
      })),
    });
  }

  if (raw.sale.any) {
    facets.push({
      param: "akcia",
      label: "Akcia",
      type: "checkbox",
      options: [{ value: "1", label: "Len zľavnené", count: raw.sale.count, checked: f.sale }],
    });
  }

  // Filterable technical parameters with a small set of distinct values in this listing
  for (const spec of [...raw.specs].sort((a, b) => a.label.localeCompare(b.label, "sk"))) {
    const isFlag = spec.values.length === 1 && spec.seen < raw.scopeTotal; // e.g. "Bezuhlíkový motor: áno"
    if (spec.seen < 2 || spec.values.length > MAX_SPEC_OPTIONS || (spec.values.length < 2 && !isFlag)) continue;
    const selected = f.specs[spec.key] ?? [];
    const values = [...spec.values].sort((a, b) => {
      const na = Number(a.value);
      const nb = Number(b.value);
      return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.value.localeCompare(b.value, "sk");
    });
    facets.push({
      param: SPEC_PREFIX + spec.key,
      label: stripParens(spec.label),
      type: "checkbox",
      options: values.map((v) => ({
        value: v.value,
        label: formatSpecValue(v.value, spec.unit),
        count: v.count,
        checked: selected.includes(v.value),
      })),
    });
  }

  const activeCount =
    f.brands.length +
    f.platforms.length +
    (f.kit ? 1 : 0) +
    (f.sale ? 1 : 0) +
    (f.priceMin != null || f.priceMax != null ? 1 : 0) +
    (f.deliveryMax != null ? 1 : 0) +
    Object.values(f.specs).reduce((s, v) => s + v.length, 0);

  return {
    filters: { ...f, page: raw.page },
    facets,
    price: {
      min: raw.priceMin != null ? Math.floor(raw.priceMin / 100) : 0,
      max: raw.priceMax != null ? Math.ceil(raw.priceMax / 100) : 0,
    },
    scopeTotal: raw.scopeTotal,
    total: raw.total,
    pageCount: raw.pageCount,
    items,
    activeCount,
  };
}

// Page numbers for the pager: always the first and the last page and the ones around the current page,
// null = a gap ("…"). At most 7 slots, so the row has the same width on every page and never outgrows the layout.
export function pagerPages(page: number, pageCount: number): (number | null)[] {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, null, pageCount];
  if (page >= pageCount - 3) return [1, null, ...Array.from({ length: 5 }, (_, i) => pageCount - 4 + i)];
  return [1, null, page - 1, page, page + 1, null, pageCount];
}

// "Hmotnosť (EPTA)" → "Hmotnosť" so differently labelled weights read as one filter.
function stripParens(label: string): string {
  return label.replace(/\s*\([^)]*\)\s*$/, "");
}

// Builds a listing URL from the current params with some keys replaced (null removes the key).
export function listingHref(basePath: string, sp: SearchParams, changes: Record<string, string | null>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    if (key in changes) continue;
    list(value).forEach((v) => params.append(key, v));
  }
  for (const [key, value] of Object.entries(changes)) {
    if (value != null) params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

// Drops one value of a multi-value param, or whole params, and resets paging ("remove filter" chips).
export function listingHrefWithout(
  basePath: string,
  sp: SearchParams,
  param: string | string[],
  value?: string,
): string {
  const drop = Array.isArray(param) ? param : [param];
  const params = new URLSearchParams();
  for (const [key, v] of Object.entries(sp)) {
    if (key === "strana") continue;
    list(v).forEach((item) => {
      if (drop.includes(key) && (value === undefined || item === value)) return;
      params.append(key, item);
    });
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}
