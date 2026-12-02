import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getCategories,
  getCategoryContext,
  getListing,
  getNavCategories,
  getShopSettings,
} from "@/lib/catalog";
import { CategoryZone } from "@/components/shop/category-zone";
import { ListingSkeleton, ListingView } from "@/components/shop/listing-view";
import { HondaEnginePriceList } from "@/components/shop/honda-engine-pricelist";
import css from "@/components/shop/shop.module.css";

// The engines category also lists every Honda GX variant from the official price list.
const ENGINE_CATEGORY = "motory";

export async function generateStaticParams() {
  const categories = await getCategories();
  return categories.filter((c) => c.productCount > 0).map((c) => ({ slug: c.slug }));
}

export async function generateMetadata({ params }: PageProps<"/kategoria/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const ctx = await getCategoryContext(slug);
  if (!ctx || ctx.category.productCount === 0) return { title: "Kategória nenájdená" };
  return { title: ctx.category.name, description: ctx.category.description ?? undefined };
}

async function CategoryHeader({ params }: Pick<PageProps<"/kategoria/[slug]">, "params">) {
  const { slug } = await params;
  const [ctx, nav] = await Promise.all([getCategoryContext(slug), getNavCategories()]);
  // empty categories (e.g. only hidden brands) are not linked anywhere, so their URL is gone too
  if (!ctx || ctx.category.productCount === 0) notFound();
  const { category, ancestors, children, siblings } = ctx;
  const subnav = children.length > 0 ? children : siblings;
  const rootSlug = ancestors[0]?.slug ?? category.slug;

  return (
    <header className={css.pageHead}>
      <CategoryZone rootSlug={rootSlug} index={nav.findIndex((c) => c.slug === rootSlug) + 1} count={nav.length} />
      <nav aria-label="Omrvinky">
        <ol className={css.crumbs}>
          <li>
            <Link href="/">Domov</Link>
          </li>
          {ancestors.map((a) => (
            <li key={a.slug}>
              <Link href={`/kategoria/${a.slug}`}>{a.name}</Link>
            </li>
          ))}
          <li aria-current="page">{category.name}</li>
        </ol>
      </nav>
      <h1 className={css.pageTitle}>{category.name}</h1>
      {category.description && <p className={css.pageLede}>{category.description}</p>}
      {subnav.length > 0 && (
        <ul className={css.subcats} aria-label={children.length > 0 ? "Podkategórie" : "Súvisiace kategórie"}>
          {subnav.map((c) => (
            <li key={c.slug}>
              {/* prefetch: the next subcategory is loaded ahead of the click, so switching shows no skeleton */}
              <Link
                href={`/kategoria/${c.slug}`}
                prefetch
                className={css.subcat}
                aria-current={c.slug === category.slug ? "page" : undefined}
              >
                {c.name} <span>{c.productCount}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </header>
  );
}

async function CategoryListing({ params, searchParams }: PageProps<"/kategoria/[slug]">) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const settings = await getShopSettings();
  const [listing, engines] = await Promise.all([
    getListing({ category: slug }, sp, settings.handlingDays),
    // every engine we sell, to link the rows of the price list (a small category)
    slug === ENGINE_CATEGORY ? getListing({ category: slug }, {}, settings.handlingDays, 500) : null,
  ]);
  return (
    <>
      <ListingView
        listing={listing}
        searchParams={sp}
        basePath={`/kategoria/${slug}`}
        handlingDays={settings.handlingDays}
      />
      {engines && (
        <HondaEnginePriceList
          offered={
            new Map(
              engines.items
                .filter((p) => p.sku)
                .map((p) => [p.sku!, { slug: p.slug, name: p.name, image: p.image?.path ?? null }]),
            )
          }
          phone={settings.phone}
        />
      )}
    </>
  );
}

export default function CategoryPage(props: PageProps<"/kategoria/[slug]">) {
  return (
    <div className={`${css.wrap} ${css.page}`}>
      <Suspense fallback={<div className={css.pageHeadSkeleton} aria-hidden="true" />}>
        <CategoryHeader params={props.params} />
      </Suspense>
      <Suspense fallback={<ListingSkeleton />}>
        <CategoryListing {...props} />
      </Suspense>
    </div>
  );
}
