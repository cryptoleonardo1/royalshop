import config from "../../supabase/seed-data/ceg-config.json";

// CEG (Slovak B2B wholesaler): price rule shared by the catalog import (scripts/import-ceg.ts) and any later
// price sync. The feed's PRICE_VAT is, despite its name, CEG's list price WITHOUT VAT (two decimals). The shop
// sells at that price plus a flat markup plus VAT (founder decision 2026-12-02: 25 %, `markup_pct` in
// ceg-config.json). Our real purchase price (the discount off the list price) is not in the feed: the import
// takes the discount from a git-ignored file and, until we know it, books the list price as the cost.

export const CEG_SUPPLIER = config.supplier_slug;
export const CEG_VAT_RATE = config.vat_rate;
export const CEG_MARKUP_PCT = config.markup_pct;

// Through whole cents, so the rounding is exact: cents = net cents * (1 + markup) * (1 + VAT)
export function cegGrossCents(netEur: number): number {
  const netCents = Math.round(netEur * 100);
  return Math.round((netCents * (100 + CEG_MARKUP_PCT) * (100 + CEG_VAT_RATE)) / 10_000);
}

// Our purchase price (product_costs, admin only): the list price less our discount. With no discount given
// the cost is the list price, so the margin shown in the admin is the lowest it can be.
export function cegCostCents(netEur: number, discountPct = 0): number {
  return Math.round(Math.round(netEur * 100) * (1 - discountPct / 100));
}
