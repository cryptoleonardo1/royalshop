-- B2B delivery bands (2026-12-07). Set without VAT (6,90 / 13,90 / 34 / 59 / 119 / 169 €), stored gross at
-- 23 % like every shop price. Parcels up to 50 kg go by courier, heavier orders by our own van or a pallet
-- carrier. The old "balík do 40 kg" band at 9,90 € lost money on 30-40 kg parcels. Still estimates from
-- carrier list prices; same values as DEFAULT_SHIPPING_RATES in src/lib/shipping.ts.

alter table public.company_settings
  alter column shipping_rates set default '[
    {"name": "balík do 5 kg", "maxKg": 5, "priceCents": 849},
    {"name": "balík do 30 kg", "maxKg": 30, "priceCents": 1710},
    {"name": "balík do 50 kg", "maxKg": 50, "priceCents": 4182},
    {"name": "paleta do 100 kg", "maxKg": 100, "priceCents": 7257},
    {"name": "paleta do 300 kg", "maxKg": 300, "priceCents": 14637},
    {"name": "paleta nad 300 kg", "maxKg": null, "priceCents": 20787}
  ]'::jsonb;

update public.company_settings set shipping_rates = default;
