import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { getListing, getShopSettings } from "@/lib/catalog";
import { ListingSkeleton, ListingView } from "@/components/shop/listing-view";
import css from "@/components/shop/shop.module.css";

export const metadata: Metadata = {
  title: "Všetky produkty",
  description: "Celý sortiment: stavebné stroje, elektrické a ručné náradie, meracia technika a príslušenstvo. Ceny bez DPH aj s DPH.",
};

async function AllProductsListing({ searchParams }: Pick<PageProps<"/produkty">, "searchParams">) {
  const [sp, settings] = await Promise.all([searchParams, getShopSettings()]);
  const listing = await getListing({}, sp, settings.handlingDays);
  return <ListingView listing={listing} searchParams={sp} basePath="/produkty" handlingDays={settings.handlingDays} />;
}

export default function AllProductsPage(props: PageProps<"/produkty">) {
  return (
    <div className={`${css.wrap} ${css.page}`}>
      <header className={css.pageHead}>
        <nav aria-label="Omrvinky">
          <ol className={css.crumbs}>
            <li>
              <Link href="/">Domov</Link>
            </li>
            <li aria-current="page">Všetky produkty</li>
          </ol>
        </nav>
        <h1 className={css.pageTitle}>Celý sortiment</h1>
        <p className={css.pageLede}>
          Stavebné stroje a profesionálne náradie na jednom mieste. Filtrujte podľa značky, parametrov alebo ceny.
        </p>
      </header>
      <Suspense fallback={<ListingSkeleton />}>
        <AllProductsListing searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
