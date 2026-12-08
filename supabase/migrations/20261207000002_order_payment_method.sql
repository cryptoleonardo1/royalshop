-- How the customer chose to pay in the checkout (2026-12-07): by card (Stripe, amount held until we confirm)
-- or by bank transfer to our account (PAY by square QR on the order page, recorded by the admin step
-- "Zaplatená" with provider bank_transfer). What was actually paid stays in public.payments.

alter table public.orders
  add column payment_method text not null default 'card'
    check (payment_method in ('card', 'bank_transfer'));
