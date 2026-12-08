// How the shop sells in MVP phase 1 (docs/10-mvp-b2b-plan.md, decisions of 2026-12-02). No server imports:
// the cart and the checkout form read this in the browser too.

// Companies and sole traders only (an order needs IČO). The consumer flow (reservation, withdrawal,
// customer_type = 'person') stays in the code and the database, it is only not offered: set to false to bring
// the choice back in the checkout.
export const B2B_ONLY = true;

// Card payments through Stripe (decision of 2026-12-08: launch with bank transfer only, instant SEPA payments
// are free and usual in B2B). The Stripe code stays; set to true to offer the card again in the checkout and on
// the order page. With false every new order is a bank-transfer order and needs a valid IBAN in the settings.
export const CARD_PAYMENTS = false;

// Smallest order: goods without VAT and without delivery. Checked in the cart, in the checkout and again by
// the server when the order is placed.
// 100 € since 2026-12-07: below it the margin does not cover the supplier's delivery to us plus the courier.
export const MIN_ORDER_NET_CENTS = 100_00;
