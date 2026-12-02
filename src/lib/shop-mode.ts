// How the shop sells in MVP phase 1 (docs/10-mvp-b2b-plan.md, decisions of 2026-12-02). No server imports:
// the cart and the checkout form read this in the browser too.

// Companies and sole traders only (an order needs IČO). The consumer flow (reservation, withdrawal,
// customer_type = 'person') stays in the code and the database, it is only not offered: set to false to bring
// the choice back in the checkout.
export const B2B_ONLY = true;

// Smallest order: goods without VAT and without delivery. Checked in the cart, in the checkout and again by
// the server when the order is placed.
export const MIN_ORDER_NET_CENTS = 50_00;
