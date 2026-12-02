-- Catalog reads move into the database (docs/10-mvp-b2b-plan.md, step 1): with ~10 000 listed products the
-- storefront can no longer load the whole catalog into one cache entry and filter it in JS.
--
-- 1. shop_assortment: allow-list of (supplier, brand) pairs the shop sells. Replaces the deny list in
--    src/lib/shop-brands.ts. Source of truth: supabase/seed-data/shop-assortment.json, applied by
--    scripts/sync-assortment.ts. The same brand may be allowed from one supplier only (NTC from CEG, not Unicon).
-- 2. shop_products: active products of an allowed pair. Every storefront read and the order pricing go
--    through this view, so a product outside the assortment acts as if it were not in the database.
-- 3. catalog_listing(): one listing page with facet counts, filtered, sorted and paged in SQL.
-- 4. catalog_overview(): product counts per category and per brand, delivery-time range.

create table public.shop_assortment (
  supplier_id uuid not null references public.suppliers (id) on delete cascade,
  brand_id uuid not null references public.brands (id) on delete cascade,
  primary key (supplier_id, brand_id)
);

alter table public.shop_assortment enable row level security;

create policy "public read assortment" on public.shop_assortment
  for select to anon, authenticated using (true);
create policy "admin all" on public.shop_assortment
  to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- Start from what the storefront shows today: every pair in the catalog except the brands hidden by the
-- deny list on 2026-12-02. scripts/sync-assortment.ts replaces this with the MVP list.
insert into public.shop_assortment (supplier_id, brand_id)
select distinct p.supplier_id, p.brand_id
from public.products p
join public.brands b on b.id = p.brand_id
where p.supplier_id is not null
  and b.slug not in (
    'golz', 'atlas-copco', 'bosch', 'milwaukee',
    '2m2-group', 'bradas', 'cerva', 'dewalt', 'hazet', 'kukko', 'metalkov', 'meva', 'profiair', 'saalet',
    'scangrip', 'bgs', 'daihen', 'facom', 'fervi', 'horizont', 'metabo', 'mikov', 'spokar',
    'tunali-wheelbarows', 'workers-best', 'ziipa', 'festa-westberg', 'festool'
  );

create view public.shop_products
with (security_invoker = true) as
select p.*
from public.products p
where p.status = 'active'
  and exists (
    select 1 from public.shop_assortment a
    where a.supplier_id = p.supplier_id and a.brand_id = p.brand_id
  );

grant select on public.shop_products to anon, authenticated, service_role;

create index products_supplier_brand_idx on public.products (supplier_id, brand_id);
create index product_specs_filterable_idx on public.product_specs (key) where is_filterable;

-- ───────────────────────────── Listing ─────────────────────────────
-- Scope = listed products of a category subtree (p_category) and / or a full-text match (p_query, a tsquery
-- over products.search_vector); both null = the whole shop.
-- Every product gets the list of filter groups it fails. A product with no failed group is in the result.
-- A facet group counts the products that fail nothing or only that group, so an option shows how many
-- products ticking it would give (the same rule the JS listing had).
-- Returns ids of the requested page in order; the caller loads the cards (src/lib/catalog.ts).
create or replace function public.catalog_listing(
  p_category text default null,
  p_query text default null,
  p_brands text[] default null,     -- brand slugs
  p_platforms text[] default null,  -- products.battery_platform values
  p_kit boolean default null,
  p_sale boolean default false,
  p_price_min int default null,     -- cents, gross
  p_price_max int default null,
  p_lead_max int default null,      -- supplier lead time (max days) at most
  p_specs jsonb default '{}'::jsonb, -- {"spec key": ["value", ...]}
  p_sort text default 'odporucane',
  p_page int default 1,
  p_page_size int default 12
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with recursive cats as (
    select c.id from public.categories c where c.slug = p_category
    union all
    select c.id from public.categories c join cats on c.parent_id = cats.id
  ),
  scope as materialized (
    select p.id, p.name, p.battery_platform, p.is_kit, p.is_featured, p.price_on_request,
           p.price_gross_cents as price,
           b.slug as brand_slug, b.name as brand_name,
           coalesce(s.lead_time_days_max, 2) as lead_max,
           -- Omnibus reference price, only for marked-down products (src/lib/pricing.ts)
           case when p.compare_at_price_cents > p.price_gross_cents
                then coalesce(public.lowest_price_30d(p.id), p.compare_at_price_cents) end as ref,
           p.id in (select i.product_id from public.product_images i) as has_image
    from public.shop_products p
    join public.brands b on b.id = p.brand_id
    left join public.suppliers s on s.id = p.supplier_id
    where p.is_listed
      and (p_category is null or p.category_id in (select cats.id from cats))
      and (p_query is null or p.search_vector @@ to_tsquery('simple', p_query))
  ),
  priced as (
    select s.*,
           case when s.ref > s.price then round((1 - s.price::numeric / s.ref) * 100)::int else 0 end as pct
    from scope s
  ),
  -- Specs that can be filtered on: every spec whose key is filterable on some product. A product matches by
  -- key and value even where its own row is not marked filterable; the facet itself is built from the
  -- filterable rows only.
  filterable_keys as materialized (
    select distinct fk.key from public.product_specs fk where fk.is_filterable
  ),
  spec as materialized (
    select ps.product_id, ps.key, ps.value, ps.label, ps.unit, ps.is_filterable
    from filterable_keys k
    join public.product_specs ps on ps.key = k.key
    where ps.product_id in (select scope.id from scope)
  ),
  wanted as (
    select w.key, array(select jsonb_array_elements_text(w.value)) as vals
    from jsonb_each(coalesce(p_specs, '{}'::jsonb)) w
    where jsonb_typeof(w.value) = 'array'
  ),
  flagged as materialized (
    select p.*,
           array_remove(array[
             case when p_brands is not null and p.brand_slug <> all (p_brands) then 'brand' end,
             case when p_platforms is not null and p.battery_platform <> all (p_platforms) then 'platform' end,
             case when p_kit is not null and p.is_kit <> p_kit then 'kit' end,
             case when p_sale and p.pct = 0 then 'sale' end,
             -- a price filter cannot place a product without a public price
             case when (p_price_min is not null or p_price_max is not null)
                   and (p.price_on_request
                        or p.price < coalesce(p_price_min, 0)
                        or p.price > coalesce(p_price_max, 2147483647)) then 'price' end,
             case when p_lead_max is not null and p.lead_max > p_lead_max then 'delivery' end
           ]::text[], null)
           || array(
             select 'spec:' || w.key from wanted w
             where not exists (
               select 1 from spec sp
               where sp.product_id = p.id and sp.key = w.key and sp.value = any (w.vals)
             )
           ) as fails
    from priced p
  ),
  totals as (
    select count(*) as scope_total,
           count(*) filter (where f.fails = '{}') as total,
           min(f.price) filter (where not f.price_on_request) as price_min,
           max(f.price) filter (where not f.price_on_request) as price_max,
           coalesce(bool_or(f.pct > 0), false) as any_sale,
           count(*) filter (where f.pct > 0 and f.fails <@ array['sale']) as sale_count,
           coalesce(bool_or(f.battery_platform <> 'none' and f.is_kit), false) as has_kit,
           coalesce(bool_or(f.battery_platform <> 'none' and not f.is_kit), false) as has_solo,
           count(*) filter (where f.battery_platform <> 'none' and f.is_kit and f.fails <@ array['kit']) as kit_count,
           count(*) filter (where f.battery_platform <> 'none' and not f.is_kit and f.fails <@ array['kit']) as solo_count
    from flagged f
  ),
  paging as (
    select least(greatest(coalesce(p_page_size, 12), 1), 500) as size, t.total,
           greatest(1, ceil(t.total::numeric / least(greatest(coalesce(p_page_size, 12), 1), 500))::int) as page_count
    from totals t
  ),
  -- order by + limit lets Postgres keep only the rows of the page while sorting (top-N), which matters with
  -- the ICU collation on ~10 000 names
  page_rows as (
    select x.id, x.ref, row_number() over () as rn
    from (
      select f.id, case when f.pct > 0 then f.ref end as ref
      from flagged f
      where f.fails = '{}'
      order by
        case when p_sort in ('cena-asc', 'cena-desc') then f.price_on_request::int end,
        case when p_sort = 'cena-asc' then f.price end,
        case when p_sort = 'cena-desc' then -f.price end,
        case when p_sort = 'zlava' then -f.pct end,
        case when p_sort = 'zlava' then f.price end,
        case when p_sort = 'odporucane' then (not f.is_featured)::int end,
        case when p_sort = 'odporucane' then (not f.has_image)::int end,
        f.name collate pg_catalog."sk-x-icu",
        f.id
      limit (select pg.size from paging pg)
      offset (select (least(greatest(coalesce(p_page, 1), 1), pg.page_count) - 1) * pg.size from paging pg)
    ) x
  )
  select jsonb_build_object(
    'scopeTotal', t.scope_total,
    'total', t.total,
    'page', least(greatest(coalesce(p_page, 1), 1), pg.page_count),
    'pageCount', pg.page_count,
    'priceMin', t.price_min,
    'priceMax', t.price_max,
    'sale', jsonb_build_object('any', t.any_sale, 'count', t.sale_count),
    'kit', jsonb_build_object('hasKit', t.has_kit, 'hasSolo', t.has_solo, 'kit', t.kit_count, 'solo', t.solo_count),
    'brands', (
      select coalesce(jsonb_agg(jsonb_build_object('slug', x.brand_slug, 'name', x.brand_name, 'count', x.n)
                                order by x.brand_name collate pg_catalog."sk-x-icu"), '[]'::jsonb)
      from (
        select f.brand_slug, f.brand_name, count(*) filter (where f.fails <@ array['brand']) as n
        from flagged f group by f.brand_slug, f.brand_name
      ) x
    ),
    'platforms', (
      select coalesce(jsonb_agg(jsonb_build_object('value', x.battery_platform, 'count', x.n)), '[]'::jsonb)
      from (
        select f.battery_platform, count(*) filter (where f.fails <@ array['platform']) as n
        from flagged f group by f.battery_platform
      ) x
    ),
    'delivery', (
      select coalesce(jsonb_agg(jsonb_build_object('leadMax', x.lead_max, 'count', x.n) order by x.lead_max), '[]'::jsonb)
      from (
        select f.lead_max, count(*) filter (where f.fails <@ array['delivery']) as n
        from flagged f group by f.lead_max
      ) x
    ),
    'specs', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'key', k.key, 'label', k.label, 'unit', k.unit, 'seen', k.seen, 'values', k.vals)), '[]'::jsonb)
      from (
        select v.key, min(v.label) as label, min(v.unit) as unit, sum(v.n_scope) as seen,
               jsonb_agg(jsonb_build_object('value', v.value, 'count', v.n_pool)) as vals
        from (
          select sp.key, sp.value,
                 min(sp.label) filter (where sp.is_filterable) as label,
                 min(sp.unit) filter (where sp.is_filterable) as unit,
                 count(*) filter (where sp.is_filterable) as n_scope,
                 count(*) filter (where f.fails <@ array['spec:' || sp.key]) as n_pool
          from spec sp join flagged f on f.id = sp.product_id
          group by sp.key, sp.value
          having count(*) filter (where sp.is_filterable) > 0
        ) v
        group by v.key
      ) k
    ),
    'items', (
      select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'ref', r.ref) order by r.rn), '[]'::jsonb)
      from page_rows r
    )
  )
  from totals t, paging pg
$$;

grant execute on function public.catalog_listing(text, text, text[], text[], boolean, boolean, int, int, int, jsonb, text, int, int)
  to anon, authenticated, service_role;

-- ───────────────────────────── Overview ─────────────────────────────
-- Counts of listed products: directly in each category, per brand (with the categories the brand is in),
-- and the shortest / longest supplier lead time.
create or replace function public.catalog_overview()
returns jsonb
language sql
stable
set search_path = ''
as $$
  with listed as materialized (
    select p.id, p.category_id, p.brand_id, p.supplier_id
    from public.shop_products p
    where p.is_listed
  )
  select jsonb_build_object(
    'categories', (
      select coalesce(jsonb_object_agg(c.category_id, c.n), '{}'::jsonb)
      from (select l.category_id, count(*) as n from listed l where l.category_id is not null group by l.category_id) c
    ),
    'brands', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'slug', b.slug, 'name', b.name, 'count', x.n, 'categories', x.cats)), '[]'::jsonb)
      from (
        select l.brand_id, count(*) as n, jsonb_agg(distinct l.category_id) as cats
        from listed l group by l.brand_id
      ) x
      join public.brands b on b.id = x.brand_id
    ),
    'lead', (
      select jsonb_build_object(
               'min', min(coalesce(s.lead_time_days_min, 2)), 'max', max(coalesce(s.lead_time_days_max, 2)))
      from listed l left join public.suppliers s on s.id = l.supplier_id
    )
  )
$$;

grant execute on function public.catalog_overview() to anon, authenticated, service_role;
