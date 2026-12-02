import { describe, expect, it } from "vitest";
import type { ProductSummary } from "./catalog";
import { deliveryDays, foldText, formatDeliveryDate, formatSpecValue, workDaysText } from "./format";
import {
  assembleListing,
  listingArgs,
  listingHref,
  listingHrefWithout,
  pagerPages,
  parseFilters,
  type RawListing,
} from "./listing";
import { discountPct, referencePrice } from "./pricing";

function product(over: Partial<ProductSummary> & { slug: string }): ProductSummary {
  return {
    id: over.slug,
    name: over.slug,
    sku: null,
    priceGrossCents: 10000,
    compareAtPriceCents: null,
    priceOnRequest: false,
    inStock: null,
    lowestPrice30dCents: null,
    vatRate: 23,
    batteryPlatform: "none",
    isKit: false,
    shippingClass: "courier",
    isFeatured: false,
    createdAt: "2026-10-01",
    brand: { slug: "makita", name: "Makita" },
    category: { slug: "kladiva", name: "Kladivá" },
    leadDays: { min: 2, max: 2 },
    image: null,
    specs: [],
    ...over,
  };
}

// a catalog_listing() result for 3 products, brand filter "makita" on
const raw: RawListing = {
  scopeTotal: 3,
  total: 2,
  page: 1,
  pageCount: 1,
  priceMin: 50000,
  priceMax: 400000,
  sale: { any: true, count: 1 },
  kit: { hasKit: true, hasSolo: false, kit: 1, solo: 0 },
  brands: [
    { slug: "makita", name: "Makita", count: 2 },
    { slug: "ntc", name: "NTC", count: 1 },
  ],
  platforms: [
    { value: "none", count: 0 },
    { value: "XGT_40V", count: 1 },
    { value: "LXT_18V", count: 1 },
  ],
  delivery: [
    { leadMax: 5, count: 0 },
    { leadMax: 2, count: 2 },
  ],
  specs: [
    { key: "voltage", label: "Napätie", unit: "V", seen: 2, values: [{ value: "40", count: 1 }, { value: "18", count: 1 }] },
    { key: "same", label: "Rovnaké", unit: null, seen: 3, values: [{ value: "áno", count: 2 }] },
  ],
  items: [{ id: "a", ref: null }],
};

describe("pricing (Omnibus)", () => {
  it("measures the discount from the lowest 30-day price, not compare_at", () => {
    const p = { priceGrossCents: 8000, compareAtPriceCents: 12000, lowestPrice30dCents: 10000 };
    expect(referencePrice(p)).toBe(10000);
    expect(discountPct(p)).toBe(20);
  });

  it("shows no discount when the 30-day low is not above the current price", () => {
    expect(discountPct({ priceGrossCents: 8000, compareAtPriceCents: 12000, lowestPrice30dCents: 8000 })).toBe(0);
    expect(discountPct({ priceGrossCents: 8000, compareAtPriceCents: null, lowestPrice30dCents: 9000 })).toBe(0);
  });

  it("falls back to compare_at without price history", () => {
    expect(discountPct({ priceGrossCents: 9000, compareAtPriceCents: 10000, lowestPrice30dCents: null })).toBe(10);
  });
});

describe("format", () => {
  it("folds diacritics for search", () => {
    expect(foldText("Vibračná DOSKA")).toBe("vibracna doska");
  });

  it("formats spec numbers the Slovak way", () => {
    expect(formatSpecValue("1630", "Nm").replace(/\s/g, " ")).toBe("1 630 Nm");
    expect(formatSpecValue("4.0", "Ah")).toBe("4,0 Ah");
    expect(formatSpecValue("SDS-max", null)).toBe("SDS-max");
  });

  it("uses the right plural for business days", () => {
    expect(workDaysText(4, 4)).toBe("4 pracovné dni");
    expect(workDaysText(5, 7)).toBe("5–7 pracovných dní");
    expect(workDaysText(1, 1)).toBe("1 pracovný deň");
  });

  it("adds handling and courier day to supplier lead time", () => {
    expect(deliveryDays({ min: 2, max: 2 }, 1)).toEqual({ min: 4, max: 4 });
  });

  it("formats weekdays in nominative and accusative", () => {
    const wednesday = new Date("2026-10-14T10:00:00Z");
    expect(formatDeliveryDate(wednesday).replace(/\s/g, " ")).toBe("streda 14. 10.");
    expect(formatDeliveryDate(wednesday, "acc").replace(/\s/g, " ")).toBe("stredu 14. 10.");
  });
});

describe("listing", () => {
  it("parses filters defensively", () => {
    const f = parseFilters({
      znacka: ["makita", "ntc"],
      zoradit: "zle",
      strana: "-3",
      cena_od: "abc",
      p_voltage: "18,40",
    });
    expect(f.brands).toEqual(["makita", "ntc"]);
    expect(f.sort).toBe("odporucane");
    expect(f.page).toBe(1);
    expect(f.priceMin).toBeNull();
    expect(f.specs.voltage).toEqual(["18", "40"]);
  });

  // Filtering, sorting and counting run in SQL (catalog_listing); these cover the two ends around it.
  it("turns filters into normalised arguments of catalog_listing", () => {
    const args = listingArgs(
      parseFilters({ znacka: "ntc,makita,ntc", platforma: "xgt", vybava: "solo", cena_do: "1000", dodanie: "4", p_voltage: "40,18" }),
      1,
    );
    expect(args.p_brands).toEqual(["makita", "ntc"]);
    expect(args.p_platforms).toEqual(["XGT_40V"]);
    expect(args.p_kit).toBe(false);
    expect(args.p_price_min).toBeNull();
    expect(args.p_price_max).toBe(100000);
    // 4 business days to the customer = supplier lead time of 2 (1 day handling + 1 day courier)
    expect(args.p_lead_max).toBe(2);
    expect(deliveryDays({ min: 2, max: 2 }, 1).max).toBe(4);
    expect(args.p_specs).toEqual({ voltage: ["18", "40"] });
    expect(listingArgs(parseFilters({}), 1).p_brands).toBeNull();
    // an unknown platform filters to nothing instead of being ignored
    expect(listingArgs(parseFilters({ platforma: "zle" }), 1).p_platforms).toEqual([]);
  });

  it("builds facets from the database counts", () => {
    const listing = assembleListing(raw, parseFilters({ znacka: "makita", strana: "9" }), 1, [product({ slug: "a" })]);
    const brand = listing.facets.find((f) => f.param === "znacka")!;
    expect(brand.options).toEqual([
      { value: "makita", label: "Makita", count: 2, checked: true },
      { value: "ntc", label: "NTC", count: 1, checked: false },
    ]);
    const platform = listing.facets.find((f) => f.param === "platforma")!;
    expect(platform.options.map((o) => [o.value, o.count])).toEqual([["lxt", 1], ["xgt", 1], ["siet", 0]]);
    // delivery: every distinct time except the longest, counts are cumulative
    expect(listing.facets.find((f) => f.param === "dodanie")!.options).toEqual([
      { value: "4", label: "Do 4 pracovných dní", count: 2, checked: false },
    ]);
    expect(listing.facets.find((f) => f.param === "akcia")!.options[0].count).toBe(1);
    // numeric spec values sort as numbers; a single-value spec seen on every product is not a filter
    expect(listing.facets.find((f) => f.param === "p_voltage")!.options.map((o) => o.label)).toEqual(["18 V", "40 V"]);
    expect(listing.facets.some((f) => f.param === "p_same")).toBe(false);
    expect(listing.facets.some((f) => f.param === "vybava")).toBe(false);
    expect(listing.price).toEqual({ min: 500, max: 4000 });
    expect(listing.filters.page).toBe(1); // the database clamps the page
    expect(listing.activeCount).toBe(1);
    expect(listing.total).toBe(2);
  });

  it("builds and strips filter URLs", () => {
    const sp = { znacka: ["makita", "ntc"], strana: "2" };
    expect(listingHrefWithout("/produkty", sp, "znacka", "ntc")).toBe("/produkty?znacka=makita");
    expect(listingHref("/produkty", sp, { strana: null, zoradit: "nazov" })).toBe(
      "/produkty?znacka=makita&znacka=ntc&zoradit=nazov",
    );
  });

  it("keeps the pager at 7 slots however many pages there are", () => {
    expect(pagerPages(1, 1)).toEqual([1]);
    expect(pagerPages(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(pagerPages(1, 37)).toEqual([1, 2, 3, 4, 5, null, 37]);
    expect(pagerPages(4, 37)).toEqual([1, 2, 3, 4, 5, null, 37]);
    expect(pagerPages(5, 37)).toEqual([1, null, 4, 5, 6, null, 37]);
    expect(pagerPages(33, 37)).toEqual([1, null, 32, 33, 34, null, 37]);
    expect(pagerPages(34, 37)).toEqual([1, null, 33, 34, 35, 36, 37]);
    expect(pagerPages(37, 37)).toEqual([1, null, 33, 34, 35, 36, 37]);
    expect(pagerPages(4, 8)).toEqual([1, 2, 3, 4, 5, null, 8]);
    expect(pagerPages(5, 8)).toEqual([1, null, 4, 5, 6, 7, 8]);
  });
});
